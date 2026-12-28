import type { Agent, Task } from './agent.ts';
import type { World } from '../world.ts';
import { itemActions } from '../items/item.ts';
import { weightedPick } from '../random.ts';
import { wait } from './tasks.ts';
import { useItem } from '../items/itemTasks.ts';
import { planRepair } from '../facility/repairs.ts';
import { planDisposalResponse, planSecurity } from '../facility/security.ts';
import { planEscortedStaff, planStaffEscort } from '../facility/trespass.ts';
import { planRemainsDisposal } from '../vore/remainsDisposal.ts';
import { isWorkstation, planPropTrip, planWork } from '../props/propUse.ts';
import { roomTypeDefinition } from '../rooms/roomTypes.ts';
import { planNeeds } from './needsPlanning.ts';
import { planCreatureCare } from './creatureCare.ts';
import { MORALE_BREAK } from './satisfaction.ts';
import { AGENT_ACTIVITIES, type ActivityOption } from './agentActivities.ts';
import { planningContext } from './planningContext.ts';

// Decision making: what an idle agent does next. The ordinary activities it picks between are
// in agentActivities.ts, and the shared room and route queries behind them in planningContext.ts.

function planVoluntaryTask(agent: Agent, world: World): Task[] | undefined {
  if (agent.security) return undefined;
  return planRemainsDisposal(agent, world) ?? (agent.repairTarget ? undefined : planRepair(agent, world));
}

function planPersonalLight(agent: Agent): Task[] | undefined {
  agent.updateDarkness();
  const action = agent.statuses.has('darkness') && itemActions(agent.item).find((action) => action.activates);
  return action ? [useItem(action)] : undefined;
}

/** Only security calls can preempt an interruptible disposal plan. */
export function planInterrupt(agent: Agent, world: World, current?: Task): Task[] | undefined {
  if (!agent.interruptible) return undefined;
  if (agent.meetingNeeds) return undefined;
  const needs = planNeeds(agent, world, true);
  if (needs) return needs;
  if (agent.receptionCheckIn === 'pending' && !agent.receptionist) {
    if (/maintenance/i.test(agent.character.position) && world.reception.needsMaintenanceRecovery()) {
      const repair = planRepair(agent, world);
      if (repair) return repair;
    }
    return planPersonalLight(agent);
  }
  if (agent.receptionist) return planPersonalLight(agent);
  if (agent.disposingRemains) {
    const call = planDisposalResponse(agent, world);
    return call && [call];
  }
  if (!current) return undefined;
  return planPersonalLight(agent) ?? (agent.caringForCreatures || agent.urgent || agent.security
    ? undefined : planCreatureCare(agent, world)) ?? (agent.caringForCreatures ? undefined : planVoluntaryTask(agent, world));
}

/** Picks the next thing an agent does once their plan runs out. */
export function planNext(agent: Agent, world: World): Task[] {
  agent.spot = undefined;
  agent.curiousAbout = undefined;
  if (agent.staffEscort) {
    return agent.staffEscort.leader === agent
      ? planStaffEscort(agent, world, agent.staffEscort) : planEscortedStaff(agent, agent.staffEscort);
  }
  const needs = planNeeds(agent, world);
  if (needs) {
    agent.propTrip = undefined;
    return needs;
  }
  const light = planPersonalLight(agent);
  if (light) {
    agent.propTrip = undefined;
    return light;
  }
  if (agent.receptionCheckIn === 'pending' && !agent.receptionist) {
    agent.propTrip = undefined;
    if (/maintenance/i.test(agent.character.position) && world.reception.needsMaintenanceRecovery()) {
      const repair = planRepair(agent, world);
      if (repair) return repair;
    }
    return world.reception.planCustomer(agent);
  }
  if (agent.receptionist) return world.reception.planReceptionist(agent);
  if (agent.security) {
    agent.propTrip = undefined;
    return planSecurity(agent, world, agent.security);
  }
  // Bodily upkeep, creature care and maintenance can also preempt ordinary tasks via planInterrupt.
  const voluntary = planCreatureCare(agent, world) ?? planVoluntaryTask(agent, world);
  if (voluntary) {
    agent.propTrip = undefined;
    return voluntary;
  }
  // During work hours, workstations outrank every leisure choice, including a half-finished leisure prop trip.
  const trip = agent.propTrip;
  const work = planWork(agent, world, trip && isWorkstation(trip.prop) ? trip : undefined);
  if (work) return work;
  if (agent.propTrip) {
    const leisure = planPropTrip(agent, world, agent.propTrip);
    if (leisure) return leisure;
  }
  return weightedPick(activityOptions(agent, world))?.build() ?? [wait(2, 'Standing around')];
}

/** Every ordinary activity choice, weighted by the room it happens in and by the agent's mood. */
function activityOptions(agent: Agent, world: World): ActivityOption[] {
  const context = planningContext(agent, world);
  const activityWeights = roomTypeDefinition(agent.room).activityWeights;
  return AGENT_ACTIVITIES.flatMap((activity): readonly ActivityOption[] => {
    const choices = 'options' in activity ? activity.options(context)
      : [{ weight: activity.weight(context), build: () => activity.build(context) }];
    return choices.map((choice) => ({ ...choice, weight: choice.weight * (activityWeights?.[activity.id] ?? 1) *
      (context.seekingRelief ? MORALE_BREAK.activityWeights[activity.id] ?? 1 : 1) }));
  });
}
