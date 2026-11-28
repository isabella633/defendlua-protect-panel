import { describe, expect, it } from "vitest";
import { protect } from "../index";
import { runLua } from "../testHarness";

describe("source capture regression", () => {
  it("executes VM output through a loadstring capture hook without handing it original source", () => {
    const source = 'local privateCalculation = 17 * 3; return privateCalculation';
    const build = protect(source);
    if (build.ok === false) throw new Error(build.reason);
    const result = runLua(`
      local captured = {}
      local old = load
      -- newcclosure preserves this wrapper's behavior; closure classification
      -- is deliberately irrelevant to the delivery boundary.
      loadstring = function(chunk, ...)
        captured[#captured+1] = chunk
        return old(chunk, ...)
      end
      local result = loadstring(${JSON.stringify(build.code)})()
      return result, #captured, captured[1] == ${JSON.stringify(source)},
        string.find(captured[1], "local privateCalculation", 1, true) ~= nil
    `);
    expect(result.error).toBeNull();
    expect(result.returns).toEqual([51, 1, false, false]);
  });

  it("does not compile original source at runtime", () => {
    const build = protect('print("hello")');
    if (build.ok === false) throw new Error(build.reason);
    const result = runLua(`
      loadstring = function() error("unexpected dynamic compiler call") end
      load = loadstring
      ${build.code}
    `);
    expect(result.error).toBeNull();
    expect(result.output).toEqual(["hello"]);
  });

  it("rejects unsupported Luau instead of returning a source fallback", () => {
    const result = protect("local idx = 0; idx += 1");
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("code");
  });
});