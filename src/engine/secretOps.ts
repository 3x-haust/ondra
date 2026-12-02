// What Settings › 시크릿 does with this device's keychain, for its own page and for a connected
// device's Settings showing it (engine/farSettingsHost.ts): names come back, values never.
import { secretDelete, secretOverview, secretList, secretSet, secretSync, type SavedSecrets, type SecretGroup } from "../lib/native";
import { projectsShown, state } from "../state/store";
import type { SpaceId } from "../state/types";
import { forgetSecret, noteSecrets } from "./secretMemory";

const projectOf = (id?: string | null) => (id ? (state.projects ?? []).find((p) => p.id === id && !p.host) : undefined);
const noted = (s: SavedSecrets) => (noteSecrets(s, state.projects ?? []), s);

export const secretsNow = async (): Promise<{ saved: SavedSecrets; groups: SecretGroup[] }> => ({ saved: await secretList(), groups: await secretOverview() });

/** what the workspace's projects' .env files already hold comes into the keychain */
export async function secretsSync(space: SpaceId): Promise<{ saved: SavedSecrets; added: number }> {
  const r = await secretSync(projectsShown(space).filter((p) => !p.host).map((p) => [p.id, p.folder]));
  return { saved: noted(r.saved), added: r.added.length };
}

/** a value typed in: for every job, or a project's (and its .env when asked); ENV_NOT_IGNORED when its .env isn't ignored by git */
export async function secretsSet(o: { name: string; value: string; project?: string; writeDotenv?: boolean; addIgnore?: boolean }): Promise<SavedSecrets> {
  const p = projectOf(o.project);
  if (o.project && !p) throw new Error("그 프로젝트가 없어요");
  return noted(await secretSet({ name: o.name, value: o.value, project: p?.id, folder: p?.folder, writeDotenv: !!p && !!o.writeDotenv, addIgnore: !!o.addIgnore }));
}

export async function secretsDelete(name: string, project?: string | null): Promise<SavedSecrets> {
  const p = projectOf(project);
  const s = await secretDelete({ name, project: p?.id, folder: p?.folder });
  forgetSecret(p?.id, name);
  return noted(s);
}

/** a merged row: from every place it is saved */
export async function secretsDeleteGroup(places: SecretGroup["places"]): Promise<SavedSecrets | undefined> {
  let last: SavedSecrets | undefined;
  for (const pl of places) last = await secretsDelete(pl.item, pl.project);
  return last;
}
