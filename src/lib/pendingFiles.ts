import { deleteImage, getImage, putImage } from './images';

/** Files the learner agreed to open, handed from a drop zone to the card studio across navigation. */
let pending: File[] = [];

export const setPendingFiles = (files: File[]) => {
  pending = files;
};

export function takePendingFiles(): File[] {
  const files = pending;
  pending = [];
  return files;
}

/* Files open in the card studio survive a reload: the files in IndexedDB, the list in localStorage. */

const DOCS_KEY = 'margin:studio:docs';
const fileKey = (id: string) => `studio:${id}`;

export interface StudioDocList {
  docs: { id: string; name: string }[];
  active: string | null;
}

export const keepStudioFile = (id: string, file: File) => putImage(fileKey(id), file).catch(() => undefined);
export const forgetStudioFile = (id: string) => deleteImage(fileKey(id)).catch(() => undefined);

export function saveStudioDocs(list: StudioDocList) {
  try {
    if (list.docs.length) localStorage.setItem(DOCS_KEY, JSON.stringify(list));
    else localStorage.removeItem(DOCS_KEY);
  } catch {
    // Remembered for this visit only.
  }
}

/** The files open last time, in their order; any whose file is gone are skipped. */
export async function loadStudioDocs(): Promise<{ docs: { id: string; file: File }[]; active: string | null }> {
  let list: StudioDocList = { docs: [], active: null };
  try {
    const parsed = JSON.parse(localStorage.getItem(DOCS_KEY) ?? 'null') as StudioDocList | null;
    if (parsed && Array.isArray(parsed.docs)) list = parsed;
  } catch {
    // Nothing to restore.
  }
  const docs = await Promise.all(
    list.docs.map(async ({ id, name }) => {
      const blob = await getImage(fileKey(id)).catch(() => undefined);
      return blob ? { id, file: new File([blob], name, { type: blob.type }) } : null;
    }),
  );
  return { docs: docs.filter((d) => d !== null), active: list.active };
}
