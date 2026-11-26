type Theme = "forest" | "tenny";
const key = "gear-forge-style-v1";
const valid = (s: string | null): s is Theme => s === "forest" || s === "tenny";
const root = document.documentElement;
const choices = [...document.querySelectorAll<HTMLButtonElement>("[data-ui-style]")];
const panel = document.querySelector<HTMLElement>("#study-results")!;
const target = document.querySelector<HTMLElement>("#study-results-content")!;
const metrics = document.querySelector<HTMLElement>("#metrics")!;
const source = metrics.parentElement!;
const marker = document.createComment("metrics home");
metrics.before(marker);
function apply(theme: Theme) {
  const tenny = theme === "tenny";
  root.dataset.gearStyle = theme;
  panel.hidden = !tenny;
  if (tenny) target.append(metrics);
  else marker.parentNode?.insertBefore(metrics, marker.nextSibling);
  for (const b of choices) b.setAttribute("aria-pressed", String(b.dataset.uiStyle === theme));
  document.dispatchEvent(new Event("gear-style-change"));
}
const requested = new URLSearchParams(location.search).get("style");
let saved: string | null = null;
try { saved = localStorage.getItem(key); } catch {}
apply(valid(requested) ? requested : valid(saved) ? saved : "forest");
for (const b of choices) b.addEventListener("click", () => {
  const theme = b.dataset.uiStyle;
  if (!valid(theme ?? null)) return;
  apply(theme as Theme);
  try { localStorage.setItem(key, theme!); } catch {}
  if (new URLSearchParams(location.search).has("style")) {
    const url = new URL(location.href);
    url.searchParams.delete("style");
    history.replaceState(null, "", url);
  }
});
const groups = Array.from(source.closest("aside")!.querySelectorAll<HTMLElement>(".sec-h[data-toggle]"));
for (const header of groups) {
  const section = header.closest(".sec")!;
  const body = section.querySelector(".sec-body")!;
  body.id ||= section.id + "-body";
  header.setAttribute("role", "button");
  header.setAttribute("tabindex", "0");
  header.setAttribute("aria-controls", body.id);
  const sync = () => header.setAttribute("aria-expanded", String(!section.classList.contains("collapsed")));
  new MutationObserver(sync).observe(section, { attributes: true, attributeFilter: ["class"] });
  header.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); header.click(); }
  });
  sync();
}
