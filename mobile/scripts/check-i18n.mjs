/**
 * Vérifie la traduction anglaise de l'app (npm run check:i18n, lancé par la CI) :
 *  1. chaque phrase passée à t() ou tn() a sa traduction dans src/i18n/en.ts, avec les mêmes
 *     variables ({n}, {place}…), et en.ts ne garde pas de traduction devenue inutile ;
 *  2. aucun texte visible n'est resté écrit en dur (texte JSX, libellés, messages) sans t().
 *
 * Un texte qui ne se traduit pas (nom propre, code) peut être marqué d'un commentaire
 * « i18n-ignore » sur sa ligne.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const files = [path.join(root, "App.tsx")];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.tsx?$/.test(entry.name) && !full.includes(`${path.sep}i18n${path.sep}`)) files.push(full);
  }
})(path.join(root, "src"));

const problems = [];

// Traductions anglaises
const enFile = path.join(root, "src/i18n/en.ts");
const enSource = ts.createSourceFile(enFile, fs.readFileSync(enFile, "utf8"), ts.ScriptTarget.Latest, true);
const EN = new Map();
enSource.forEachChild(function visit(node) {
  if (ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.name) || ts.isIdentifier(node.name))) {
    const key = node.name.text;
    if (EN.has(key)) problems.push(`en.ts : traduction en double pour « ${key} »`);
    if (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer)) EN.set(key, node.initializer.text);
  }
  node.forEachChild(visit);
});

const used = new Set();
const vars = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
const sameVars = (a, b) => a.size === b.size && [...a].every((v) => b.has(v));

// Textes qui ne sont pas des phrases : noms de styles, d'icônes, codes, adresses…
const NOT_TEXT = /^(?:[a-z0-9_.:/#@-]+|[A-Z0-9_]+|https?:\/\/\S+|[^A-Za-zÀ-ÿ]*)$/;
// Attributs JSX qui portent un texte lu par l'utilisateur
const TEXT_PROPS = new Set(["label", "title", "subtitle", "text", "placeholder", "accessibilityLabel", "accessibilityHint",
  "message", "hint", "confirmLabel", "cancelLabel", "sub", "fallback", "help", "description", "note", "caption", "body",
  "heading", "empty", "loadingText", "actionLabel", "badge", "aria-label", "alt"]);

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = text.split("\n");
  const where = (node) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    return { line: line + 1, ignored: lines[line].includes("i18n-ignore") };
  };
  const report = (node, message) => {
    const at = where(node);
    if (!at.ignored) problems.push(`${path.relative(root, file)}:${at.line} ${message}`);
  };

  const isTranslationCall = (node) =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["t", "tn", "msg"].includes(node.expression.text);

  function checkKey(node) {
    if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) {
      // t(libellé) : la phrase est déclarée ailleurs avec msg("…"), vérifiée là-bas
      if (ts.isTemplateExpression(node)) report(node, "t() doit recevoir une phrase entière, avec {nom} pour les variables");
      return;
    }
    used.add(node.text);
    const en = EN.get(node.text);
    if (en === undefined) report(node, `traduction anglaise manquante : « ${node.text} »`);
    else if (!sameVars(vars(node.text), vars(en))) report(node, `variables différentes en anglais : « ${node.text} »`);
  }

  function looksLikeText(value) {
    const v = value.trim();
    return v.length > 1 && !NOT_TEXT.test(v) && /[A-Za-zÀ-ÿ]{2}/.test(v) && (/[À-ÿ]/.test(v) || /\s/.test(v) || /^[A-ZÀ-Ý][a-zà-ÿ]+[.!?]?$/.test(v));
  }

  function visit(node, parentIsT = false) {
    if (isTranslationCall(node)) {
      const args = node.arguments;
      if (["t", "msg"].includes(node.expression.text) && args[0]) checkKey(args[0]);
      if (node.expression.text === "tn") {
        if (args[1]) checkKey(args[1]);
        if (args[2]) checkKey(args[2]);
      }
      args.slice(node.expression.text === "tn" ? 3 : 1).forEach((a) => visit(a));
      return;
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    // console.log(…), new Error(…) pour les développeurs, require(…)
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (/^(console\.\w+|require|reportError|setErrorContext|Symbol)$/.test(callee)) return;
    }
    if (ts.isNewExpression(node) && /Error$/.test(node.expression.getText(source)) && !/ApiError/.test(node.expression.getText(source))) return;
    if (ts.isJsxText(node)) {
      if (/[A-Za-zÀ-ÿ]{2}/.test(node.text)) report(node, `texte JSX à traduire : « ${node.text.trim()} »`);
      return;
    }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(source);
      const init = node.initializer;
      if (init && ts.isStringLiteral(init) && TEXT_PROPS.has(name) && looksLikeText(init.text)) {
        report(init, `${name}="${init.text}" à traduire`);
      }
      if (init && ts.isJsxExpression(init) && init.expression) visit(init.expression);
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      visit(node.initializer);
      return;
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && looksLikeText(node.text)) {
      // Comparaisons et clés (switch, ===, Record) : pas affichés
      const parent = node.parent;
      const isCompared = parent && (ts.isCaseClause(parent) || (ts.isBinaryExpression(parent) && /=/.test(parent.operatorToken.getText(source))));
      const isElementKey = parent && ts.isElementAccessExpression(parent);
      if (!isCompared && !isElementKey) report(node, `texte à traduire : « ${node.text} »`);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const pieces = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      // Une adresse (/products/${ean}, https://…) n'a pas d'espace : seules les phrases en ont
      if (pieces.some((p) => /[A-Za-zÀ-ÿ]{2}\s|\s[A-Za-zÀ-ÿ]{2}/.test(p))) {
        report(node, `texte à traduire (gabarit) : « ${node.getText(source).slice(0, 80)} »`);
      }
      node.templateSpans.forEach((s) => visit(s.expression));
      return;
    }
    node.forEachChild((child) => visit(child, parentIsT));
  }
  visit(source);
}

for (const key of EN.keys()) {
  if (!used.has(key)) problems.push(`en.ts : traduction inutilisée « ${key} »`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problème(s) de traduction.`);
  process.exit(1);
}
console.log(`Traductions : ${used.size} phrases, toutes traduites en anglais.`);
