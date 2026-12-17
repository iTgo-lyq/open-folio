export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "openfolio.theme";

// Sets `.dark` on <html> before hydration; temporarily mirrors `data-theme` during T2-T3 migration.
export const themeScript = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,m=matchMedia("(prefers-color-scheme: dark)");var s=function(){try{var v=localStorage.getItem(k);return v==="light"||v==="dark"?v:null}catch(e){return null}};var a=function(){var t=s()||(m.matches?"dark":"light");d.classList.toggle("dark",t==="dark");d.setAttribute("data-theme",t)};a();m.addEventListener("change",a);addEventListener("storage",function(e){if(e.key===k)a()})}catch(e){}})()`;

export function readTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Fallback to in-page update if storage is unavailable.
  }
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.dataset.theme = theme;
}
