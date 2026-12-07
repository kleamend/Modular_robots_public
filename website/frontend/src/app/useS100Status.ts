import type { Models } from "../api/client";

export const defaultS100Host = "192.0.2.10";

export type S100Status = {
  host: string;
  snapshot?: Models["S100Status"]["snapshot"];
  connection: string;
  error?: string;
  connect: (host: string) => Promise<void>;
};

export function useS100Status(): S100Status {
  return { host: "", connection: "本地模拟", connect: async () => {} };
}
