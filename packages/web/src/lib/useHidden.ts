import { useSyncExternalStore } from "react";
import { hiddenKeys, subscribe } from "./toast.js";

const none: ReadonlySet<string> = new Set();
export const useHidden = (): ReadonlySet<string> => useSyncExternalStore(subscribe, hiddenKeys, () => none);
