import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProject, ValidationError } from "../src/lib/projects";

test("accepts and normalizes real project settings", () => {
  assert.deepEqual(parseProject({ name: "  My film  ", fps: 24 }), { name: "My film", fps: 24 });
  assert.deepEqual(parseProject({ name: "मेरी कहानी" }), { name: "मेरी कहानी", fps: 30 });
  assert.equal(parseProject({ name: "x".repeat(100), fps: 60 }).name.length, 100);
});

test("rejects malformed names and unsupported frame rates", () => {
  for (const input of [null, [], "film", {}, { name: "  " }, { name: 42 }, { name: "x".repeat(101) }, { name: "bad\nname" }, { name: "Film", fps: "30" }, { name: "Film", fps: 29.97 }, { name: "Film", fps: 0 }]) {
    assert.throws(() => parseProject(input), ValidationError);
  }
});
