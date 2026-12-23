// Pixel debris thrown from a cue's feet: it falls, bounces once on the floor and fades out.

import { range } from '../../random.ts';
import type { Room } from '../../rooms/room.ts';
import { feedbackColor, type LiveCue } from './feedbackCues.ts';
import { drawSpark } from './feedbackDraw.ts';
import { FEEDBACK_LIMITS, SPARK_FEEL, type SparkSpec } from './feedbackTuning.ts';

interface Spark {
  room: Room;
  x: number; y: number; z: number;
  vx: number; vz: number;
  gravity: number; bounce: number;
  color: string;
  age: number; life: number;
}

export class SparkField {
  private sparks: Spark[] = [];

  /** How many sparks are alive. */
  get length() { return this.sparks.length; }

  /** Throws a cue's debris. It draws from the shared simulation random stream, so keep the draw order. */
  burst(spec: SparkSpec, cue: LiveCue) {
    const count = Math.round(range(spec.count[0], spec.count[1]));
    const { scatter } = SPARK_FEEL;
    for (let i = 0; i < count && this.sparks.length < FEEDBACK_LIMITS.sparks; i++) {
      const color = spec.colors[Math.floor(range(0, spec.colors.length)) % spec.colors.length];
      this.sparks.push({
        room: cue.room,
        x: cue.point.x + range(-scatter.x, scatter.x), y: cue.point.y + range(-scatter.y, scatter.y), z: 0,
        vx: range(spec.speed[0], spec.speed[1]) * (range(0, 1) < 0.5 ? -1 : 1),
        vz: range(spec.up[0], spec.up[1]),
        gravity: spec.gravity, bounce: spec.bounce,
        color: feedbackColor(color, cue.actor), age: 0, life: range(spec.life[0], spec.life[1]),
      });
    }
  }

  update(dt: number) {
    for (const spark of this.sparks) step(spark, dt);
    this.sparks = this.sparks.filter((spark) => spark.age < spark.life);
  }

  draw(ctx: CanvasRenderingContext2D, viewed: Room) {
    for (const spark of this.sparks) {
      if (spark.room !== viewed) continue;
      drawSpark(ctx, spark.x, spark.y - spark.z, spark.color, 1 - (spark.age / spark.life) ** 2);
    }
  }

  clear() {
    this.sparks = [];
  }
}

function step(spark: Spark, dt: number) {
  spark.age += dt;
  spark.vz -= spark.gravity * dt;
  spark.x += spark.vx * dt;
  spark.z += spark.vz * dt;
  if (spark.z < 0) {
    spark.z = 0;
    spark.vz = -spark.vz * spark.bounce;
    spark.vx *= SPARK_FEEL.bounceFriction;
  }
}
