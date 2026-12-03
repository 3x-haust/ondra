import { accountBase, freshState } from "./store";
import type { AppState } from "./types";

export const testState = (): AppState => ({ ...freshState(), accounts: [{ ...accountBase(), id: "default", space: "home", label: "기본" }] });
