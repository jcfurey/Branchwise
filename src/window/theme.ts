import { DEFAULT_DISPLAY } from "@/shared/defaultSettings";

// What VS Code puts on every webview: its theme's colours as variables, and the look of an
// element that has no style of its own. The names are VS Code's, the colours are Branchwise's own,
// chosen to sit beside Zed's default themes, and the page follows the system's light or dark.

type Colours = Readonly<Record<string, string>>;

const LIGHT: Colours = {
  "button-background": "#2f6fd6",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#2560bf",
  "charts-green": "#3b7d2e",
  "checkbox-background": "#ffffff",
  descriptionForeground: "#5d616b",
  "dropdown-background": "#ffffff",
  "dropdown-border": "#c9c9cf",
  "dropdown-foreground": "#2a2c33",
  "editor-background": "#fafafa",
  "editor-foreground": "#2a2c33",
  "editorCursor-foreground": "#2f6fd6",
  "editorHoverWidget-background": "#f1f1f2",
  "editorHoverWidget-border": "#c9c9cf",
  "editorHoverWidget-foreground": "#2a2c33",
  "editorOverviewRuler-addedForeground": "#3b7d2e99",
  "editorOverviewRuler-border": "#7f7f7f4d",
  "editorOverviewRuler-wordHighlightStrongForeground": "#8f6bb8cc",
  "editorWarning-foreground": "#96650a",
  errorForeground: "#bf2f27",
  focusBorder: "#2f6fd6",
  foreground: "#2a2c33",
  "gitDecoration-addedResourceForeground": "#3b7d2e",
  "gitDecoration-conflictingResourceForeground": "#a3369a",
  "gitDecoration-deletedResourceForeground": "#bf2f27",
  "gitDecoration-modifiedResourceForeground": "#8a5d09",
  "input-background": "#ffffff",
  "input-border": "#c9c9cf",
  "input-foreground": "#2a2c33",
  "keybindingLabel-background": "#dddddd66",
  "keybindingLabel-border": "#c0c0c6",
  "keybindingLabel-foreground": "#43464f",
  "list-activeSelectionBackground": "#d5e3fa",
  "list-activeSelectionForeground": "#1d1f24",
  "list-dropBackground": "#2f6fd633",
  "list-hoverBackground": "#eaeaec",
  "list-inactiveSelectionBackground": "#e2e4e9",
  "menu-background": "#ffffff",
  "menu-foreground": "#2a2c33",
  "menu-selectionBackground": "#2f6fd6",
  "menu-selectionForeground": "#ffffff",
  "scrollbar-shadow": "#00000026",
  "scrollbarSlider-activeBackground": "#00000080",
  "scrollbarSlider-background": "#64646466",
  "scrollbarSlider-hoverBackground": "#646464a6",
  "testing-iconPassed": "#3b7d2e",
  "textCodeBlock-background": "#e6e6e9",
  "textLink-foreground": "#2560bf",
  "tree-indentGuidesStroke": "#a9a9b0",
  "widget-shadow": "#00000029"
};

const DARK: Colours = {
  "button-background": "#3567b8",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#3d71c6",
  "charts-green": "#98c379",
  "checkbox-background": "#31353e",
  descriptionForeground: "#a0a5b0",
  "dropdown-background": "#2b2f37",
  "dropdown-border": "#464b57",
  "dropdown-foreground": "#dce0e5",
  "editor-background": "#272a31",
  "editor-foreground": "#dce0e5",
  "editorCursor-foreground": "#74ade8",
  "editorHoverWidget-background": "#2f333b",
  "editorHoverWidget-border": "#464b57",
  "editorHoverWidget-foreground": "#dce0e5",
  "editorOverviewRuler-addedForeground": "#98c37999",
  "editorOverviewRuler-border": "#7f7f7f4d",
  "editorOverviewRuler-wordHighlightStrongForeground": "#c0a0c0cc",
  "editorWarning-foreground": "#dec184",
  errorForeground: "#e58a80",
  focusBorder: "#5b9be0",
  foreground: "#dce0e5",
  "gitDecoration-addedResourceForeground": "#98c379",
  "gitDecoration-conflictingResourceForeground": "#d29ae0",
  "gitDecoration-deletedResourceForeground": "#e58a80",
  "gitDecoration-modifiedResourceForeground": "#dec184",
  "input-background": "#1f2228",
  "input-border": "#464b57",
  "input-foreground": "#dce0e5",
  "keybindingLabel-background": "#8080802b",
  "keybindingLabel-border": "#555b68",
  "keybindingLabel-foreground": "#cdd1d8",
  "list-activeSelectionBackground": "#3b4a63",
  "list-activeSelectionForeground": "#ffffff",
  "list-dropBackground": "#5b9be040",
  "list-hoverBackground": "#333740",
  "list-inactiveSelectionBackground": "#3a3f4a",
  "menu-background": "#2b2f37",
  "menu-foreground": "#dce0e5",
  "menu-selectionBackground": "#3567b8",
  "menu-selectionForeground": "#ffffff",
  "scrollbar-shadow": "#00000066",
  "scrollbarSlider-activeBackground": "#bfbfbf66",
  "scrollbarSlider-background": "#79797966",
  "scrollbarSlider-hoverBackground": "#646464b3",
  "testing-iconPassed": "#98c379",
  "textCodeBlock-background": "#1f2228",
  "textLink-foreground": "#74ade8",
  "tree-indentGuidesStroke": "#585d69",
  "widget-shadow": "#00000066"
};

const declarations = (colours: Colours) =>
  Object.entries(colours)
    .map(([name, colour]) => `--vscode-${name}:${colour};`)
    .join("");

/** The lane colours are the same in every theme, as they are in VS Code. */
const LANES = DEFAULT_DISPLAY.graphColours
  .map((lane) => /^var\((--[\w-]+), (#\w+)\)$/.exec(lane)!)
  .map(([, name, colour]) => `${name}:${colour};`)
  .join("");

const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Ubuntu,sans-serif';
const CODE_FONT = 'ui-monospace,Menlo,Monaco,Consolas,"DejaVu Sans Mono",monospace';

/** The variables and base styles of a window of its own, in the place of VS Code's. */
export const THEME = [
  `:root{color-scheme:light dark;--vscode-font-family:${FONT};--vscode-editor-font-family:${CODE_FONT};${LANES}${declarations(LIGHT)}}`,
  `@media (prefers-color-scheme:dark){:root{${declarations(DARK)}}}`,
  "html{scrollbar-color:var(--vscode-scrollbarSlider-background) var(--vscode-editor-background)}",
  "body{margin:0;padding:0 20px;overscroll-behavior-x:none;background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);font:13px var(--vscode-font-family)}",
  "a{color:var(--vscode-textLink-foreground)}"
].join("\n");

/** For the test that the page finds every colour it asks for. */
export const THEME_COLOURS = { light: LIGHT, dark: DARK };
