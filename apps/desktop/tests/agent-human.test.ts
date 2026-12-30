import test from "node:test";
import assert from "node:assert/strict";
import { HumanQuestionBroker } from "../src/main/agent-human.ts";
test("ask_human waits for the user and returns the answer", async () => {
  const broker = new HumanQuestionBroker(); const controller = new AbortController();
  let notice: { questionId: string; callId: string; question: string } | undefined;
  const waiting = broker.ask("run-1", "call-1", "Which account should I use?", controller.signal, value => { notice = value; });
  assert.equal(broker.size, 1);
  assert.deepEqual(notice && { callId: notice.callId, question: notice.question }, { callId: "call-1", question: "Which account should I use?" });
  assert.equal(broker.answer(notice!.questionId, "Use the test account."), true);
  assert.equal(await waiting, "Use the test account."); assert.equal(broker.size, 0);
});
test("ask_human validates question and answer lengths", async () => {
  const broker = new HumanQuestionBroker(); const controller = new AbortController();
  assert.throws(() => broker.ask("run-1", "call-1", " ", controller.signal, () => undefined), /1 to 2,000/);
  let id = ""; const waiting = broker.ask("run-1", "call-1", "Need a choice?", controller.signal, value => { id = value.questionId; });
  assert.throws(() => broker.answer(id, " "), /1 to 8,000/);
  assert.throws(() => broker.answer(id, "x".repeat(8001)), /1 to 8,000/);
  broker.answer(id, "A"); assert.equal(await waiting, "A");
});
test("ask_human cancellation clears pending questions", async () => {
  const broker = new HumanQuestionBroker(); const controller = new AbortController(); let id = "";
  const waiting = broker.ask("run-1", "call-1", "Continue?", controller.signal, value => { id = value.questionId; });
  controller.abort("Cancelled by user"); await assert.rejects(waiting, /Cancelled by user/);
  assert.equal(broker.answer(id, "Yes"), false); assert.equal(broker.size, 0);
});
test("ask_human session cleanup leaves other sessions intact", async () => {
  const broker = new HumanQuestionBroker(); const a = new AbortController(); const b = new AbortController(); let first = "", second = "";
  const one = broker.ask("run-1", "call-1", "First?", a.signal, value => { first = value.questionId; });
  const two = broker.ask("run-2", "call-2", "Second?", b.signal, value => { second = value.questionId; });
  broker.cancelSession("run-1"); await assert.rejects(one, /cancelled with its agent session/);
  assert.equal(broker.answer(first, "No"), false); assert.equal(broker.answer(second, "Yes"), true);
  assert.equal(await two, "Yes"); assert.equal(broker.size, 0);
});
