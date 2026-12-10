import { validateTemplate, type BlueprintTemplate } from '@hearthguard/shared';

/** Saved blueprint library in localStorage, shared across rooms and sessions on this browser. */
export const LIBRARY_KEY = 'hearthguard_saved_blueprints';

export function loadLibrary(): BlueprintTemplate[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]') as unknown[];
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((r) => {
      const v = validateTemplate(r);
      return v.ok ? [v.template] : [];
    });
  } catch {
    return [];
  }
}

export function saveLibrary(list: BlueprintTemplate[]): void {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(list));
}

export function downloadTemplate(t: BlueprintTemplate): string {
  const json = JSON.stringify(t, null, 2);
  const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'blueprint';
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.hearthguard.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return json;
}

/** Parse + validate an imported file's text. A fresh id avoids clobbering an existing saved design. */
export function parseImport(text: string): { ok: true; template: BlueprintTemplate } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'File is not valid JSON' };
  }
  const v = validateTemplate(raw);
  if (!v.ok) return v;
  return { ok: true, template: { ...v.template, id: `custom-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}` } };
}
