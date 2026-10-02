export type Theme='light'|'dark';
export type ThemePreference=Theme|'system';

export function resolveTheme(saved:string|null,prefersDark:boolean):Theme{
 const preference:ThemePreference=saved==='light'||saved==='dark'||saved==='system'?saved:'system';
 return preference==='system'?(prefersDark?'dark':'light'):preference;
}

export function nextThemePreference(current:ThemePreference):ThemePreference{
 return current==='system'?'dark':current==='dark'?'light':'system';
}
