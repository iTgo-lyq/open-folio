export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "openfolio.theme";

export const themeScript = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,m=matchMedia("(prefers-color-scheme: dark)");var s=function(){try{var v=localStorage.getItem(k);return v==="light"||v==="dark"?v:null}catch(e){return null}};var a=function(){d.setAttribute("data-theme",s()||(m.matches?"dark":"light"))};a();m.addEventListener("change",a);addEventListener("storage",function(e){if(e.key===k)a()})}catch(e){}})()`;

export function readTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Fallback to in-page update if storage is unavailable.
  }
  document.documentElement.dataset.theme = theme;
}
