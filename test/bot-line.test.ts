import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_LINE,
  GitHubApi,
  fromBot,
  type ApiRequest,
} from "../src/github-api.ts";
import { GitHub } from "../src/github.ts";

class Recorder extends GitHubApi {
  sent: { endpoint: string; input: unknown }[] = [];
  override exchange(requests: ApiRequest[]) {
    return requests.map((r) => {
      this.sent.push({ endpoint: r.endpoint, input: r.body });
      return { status: 200, headers: new Map(), text: '{"id":1}' };
    });
  }
}

test("issues and comments Avoozl writes start with the bot line", () => {
  const hub = new Recorder();
  const writes: [string, string][] = [
    ["repos/o/r/issues", "POST"],
    ["repos/o/r/issues/7", "PATCH"],
    ["repos/o/r/issues/7/comments", "POST"],
    ["repos/o/r/issues/comments/9", "PATCH"],
  ];
  for (const [endpoint, method] of writes)
    hub.api(endpoint, method, { title: "t", body: "Hello" });
  for (const { input } of hub.sent)
    assert.deepEqual(input, { title: "t", body: `${BOT_LINE}\n\nHello` });
});

test("the bot line is added once and leaves other writes alone", () => {
  assert.equal(fromBot(fromBot("x")), `${BOT_LINE}\n\nx`);
  const hub = new Recorder();
  hub.api("repos/o/r/issues/7", "PATCH", { state: "closed" });
  hub.api("repos/o/r/pulls", "POST", { body: "PR text" });
  hub.api("repos/o/r/git/commits", "POST", { message: "m" });
  assert.deepEqual(
    hub.sent.map((s) => s.input),
    [{ state: "closed" }, { body: "PR text" }, { message: "m" }],
  );
});

test("a sub-issue opened through GraphQL starts with the bot line", () => {
  const sent: unknown[] = [];
  class Graph extends GitHub {
    override login() {
      return "me";
    }
    override exchange(requests: ApiRequest[]) {
      return requests.map((r) => {
        sent.push(r.body);
        return {
          status: 200,
          headers: new Map(),
          text:
            r.endpoint === "graphql"
              ? '{"data":{"createIssue":{"issue":{"number":5,"databaseId":9,"url":"u"}}}}'
              : '{"node_id":"R"}',
        };
      });
    }
  }
  new Graph().openSubIssue(
    "o/r",
    { number: 1, node_id: "I" } as Parameters<GitHub["openSubIssue"]>[1],
    "t",
    "Hello",
  );
  const graph = sent.at(-1) as { variables: { body: string } };
  assert.equal(graph.variables.body, `${BOT_LINE}\n\nHello`);
});
