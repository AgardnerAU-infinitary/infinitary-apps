import { expect, it } from "vitest";
import { DataCenterForge } from "./bitbucket/dataCenterForge";
import { GitLabForge } from "./gitlab/gitlabForge";

const requested = "4f1c2a9b7e3d5c6f8a0b1c2d3e4f5a6b7c8d9e0f";
const delivered = "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d";
const mergeCommit = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
const change = {
  number: 7,
  url: null,
  branch: "inf/export",
  headSha: requested,
  title: "feat: add the export",
};

// Intent: the approved receipt repair requires fallback readings to report
// the version actually found merged, not the version the caller requested.
it("GitLab carries the source version from its fallback merged request", async () => {
  const calls: string[] = [];
  const forge = new GitLabForge(
    { kind: "gitlab", host: "gitlab.example.com", owner: "acme", name: "meter", dir: "" },
    {
      token: async () => "disposable-test-key",
      apiBaseUrl: "https://gitlab.example.com/api/v4",
      fetch: async (_input, init) => {
        calls.push(init?.method ?? "GET");
        return Response.json(
          init?.method === "PUT"
            ? { iid: 7, state: "merging" }
            : { iid: 7, state: "merged", sha: delivered, merge_commit_sha: mergeCommit },
        );
      },
    },
  );
  expect(await forge.putIn(change, requested, "merge")).toEqual({
    sha: mergeCommit,
    mergedHead: delivered,
  });
  expect(calls).toEqual(["PUT", "GET"]);
});

it("Data Center carries the source version from its fallback merged request", async () => {
  const calls: string[] = [];
  let reads = 0;
  const forge = new DataCenterForge(
    { kind: "bitbucket", host: "bitbucket.example.com", owner: "scm/prj", name: "app", dir: "" },
    {
      token: async () => "disposable-test-key",
      serverUrl: "https://bitbucket.example.com",
      fetch: async (_input, init) => {
        const method = init?.method ?? "GET";
        calls.push(method);
        if (method === "POST") return Response.json({ id: 7, state: "OPEN" });
        reads += 1;
        return Response.json({
          id: 7,
          version: 3,
          state: reads === 1 ? "OPEN" : "MERGED",
          fromRef: { latestCommit: reads === 1 ? requested : delivered },
          properties: { mergeCommit: { id: mergeCommit } },
        });
      },
    },
  );
  expect(await forge.putIn(change, requested, "merge")).toEqual({
    sha: mergeCommit,
    mergedHead: delivered,
  });
  expect(calls).toEqual(["GET", "POST", "GET"]);
});
