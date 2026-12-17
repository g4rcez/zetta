/**
 * The background work the server does for each workspace on its tick. Each entry pairs a unit with the condition under which it has
 * something to do; the condition lives beside the unit's own query, in its module, so the two stay one rule.
 *
 * A new unit goes here. Leave `work` out when nothing in the database says whether it has work: it then runs for every workspace.
 */
import { agendaWork } from "../modules/agenda/scheduler";
import { appCallsWork } from "../modules/apps/service";
import { computerCopiesWork } from "../modules/computer-copies/service";
import { workScanWork } from "../modules/work/scan";
import { overdueProposalsWork, queuedWork } from "../modules/chat/service";
import { loopsWork } from "../modules/chat/loops";
import { summariesWork } from "../modules/chat/summary";
import { idleRoomsWork, roomTurnsWork } from "../modules/discussions/store";
import { triggersWork } from "../modules/features/routine-triggers";
import { workflowsWork } from "../modules/features/workflows";
import { inboundWork } from "../modules/inbound/service";
import { knowledgeWork } from "../modules/knowledge/service";
import { auditSealWork } from "../modules/audit/seal";
import { briefWork } from "../modules/brief/service";
import { batchWork } from "../modules/learning/batch";
import { forgetWork } from "../modules/learning/forget";
import { outcomesWork } from "../modules/learning/outcomes";
import { tidyWork } from "../modules/learning/tidy";
import { trialWork } from "../modules/learning/trial";
import { mailWork } from "../modules/mail/poller";
import { memoryJobsWork } from "../modules/memory/jobs";
import { memoryIndexWork, memorySourceWork } from "../modules/memory/service";
import { skillReviewWork } from "../modules/memory/skill-review";
import { phoneWork } from "../modules/phone/service";
import { followUpWork } from "../modules/tasks/store";
import type { Unit } from "./ticker";

const MINUTE = 60_000;
/** A little over a unit's own five-minute interval, so that it never finds itself asked a moment too soon. */
const FIVE_MINUTES_AND_A_BIT = 5.5 * MINUTE;

export type Services = typeof import("../services");

export function backgroundUnits(s: Services): Unit[] {
  return [
    { name: "agenda", work: agendaWork, run: () => s.agendaServices.scheduler.tick() },
    { name: "knowledge", work: knowledgeWork, run: () => s.knowledgeServices.knowledge.tick() },
    { name: "memory", work: memoryIndexWork, run: () => s.memoryServices.memory.tick() },
    {
      name: "memory:sources",
      work: memorySourceWork,
      run: () => s.memoryServices.memory.checkSources(),
    },
    { name: "memory:jobs", work: memoryJobsWork, run: () => s.memoryServices.jobs.tick() },
    { name: "skills:review", work: skillReviewWork, run: () => s.skillReview.tick() },
    { name: "learning:outcomes", work: outcomesWork, run: () => s.learning.outcomes.tick() },
    { name: "learning:trial", work: trialWork, run: () => s.lessonTrial.tick() },
    { name: "learning:batch", work: batchWork, run: () => s.lessonBatch.tick() },
    {
      name: "learning:forget",
      work: forgetWork,
      everyMs: 60 * MINUTE,
      run: () => s.lessonForget.tick(),
    },
    {
      name: "learning:tidy",
      work: tidyWork,
      // It reads a few owners a run: less often than this and a large workspace would not get through them in its week.
      everyMs: FIVE_MINUTES_AND_A_BIT,
      run: () => s.lessonTidy.tick(),
    },
    {
      name: "workflows:resume",
      work: workflowsWork,
      run: () => s.featureServices.features.workflows.tick(),
    },
    { name: "chat:summaries", work: summariesWork, run: () => s.chatSummaries.tick() },
    { name: "rooms", work: roomTurnsWork, run: () => s.discussionServices.worker.tick() },
    {
      name: "rooms:idle",
      work: idleRoomsWork,
      everyMs: FIVE_MINUTES_AND_A_BIT,
      run: () => s.discussionServices.worker.tick(),
    },
    { name: "inbound", work: inboundWork, run: () => s.inboundServices.inbound.tick() },
    { name: "mail:bot-addresses", work: mailWork, run: () => s.mailPoller.tick() },
    {
      name: "phone:numbers",
      work: phoneWork,
      run: async () => {
        await s.phoneServices.phone.syncPending();
        await s.phoneServices.phone.releaseExpired();
      },
    },
    { name: "loops", work: loopsWork, run: () => s.loopServices.driver.tick() },
    { name: "tasks:heartbeat", work: followUpWork, run: () => s.taskFollowUp.heartbeat.tick() },
    {
      name: "work:scan",
      work: workScanWork,
      everyMs: FIVE_MINUTES_AND_A_BIT,
      run: () => s.workServices.scan.due(),
    },
    { name: "chat:queues", work: queuedWork, run: () => s.chatServices.chat.drainQueues() },
    {
      name: "chat:proposals",
      work: overdueProposalsWork,
      run: () => s.chatServices.chat.expireProposals(),
    },
    { name: "apps:pending", work: appCallsWork, run: () => s.apps.expirePending() },
    {
      // Once a day per bot: the pass itself skips every bot whose last copy is less than a day old (computer-copies/store.ts).
      name: "computer:copies",
      work: computerCopiesWork,
      everyMs: 60 * MINUTE,
      run: () => s.computerCopies.tick(),
    },
    {
      name: "routines:triggers",
      work: triggersWork,
      run: () => s.featureServices.features.routineTriggers.tick(),
    },
    // The Chief's brief: a time of day is checked once a minute, so a brief is never more than a minute late.
    { name: "brief", work: briefWork, everyMs: MINUTE, run: () => s.brief.tick() },
    // The activity trail: each closed day is sealed once, a quarter of an hour after the first tick that can (modules/audit).
    {
      name: "audit:seal",
      work: auditSealWork,
      everyMs: 15 * MINUTE,
      run: () => s.auditSealer.sealOnce(new Date()),
    },
    // Events past the workspace's retention, once an hour. Nothing is removed that a seal does not cover.
    { name: "audit:retention", everyMs: 60 * MINUTE, run: () => s.auditRetention.pruneOnce() },
  ];
}
