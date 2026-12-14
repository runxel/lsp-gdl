/**
 * Array bounds checking.
 *
 * `DIM` gives an array either a fixed size or a dynamic one, and the two behave
 * very differently — from the reference guide (§ DIM):
 *
 *   - *"Indices start with 1"*, so `arr[0]` is never valid.
 *   - *"Arrays having a fixed dimension are checked for the validity of the
 *     actual index on the fixed dimension."* Overrunning a fixed dimension is a
 *     real error, not a silent extension.
 *   - *"For dynamic arrays there is no limitation for the actual index value.
 *     During the interpretation, when a non-existing dynamic array element is
 *     given a value, the necessary quantity of memory is allocated"* — and the
 *     guide warns this can blow up as an out-of-memory error, because *"each
 *     index - even of a possibly wrong, huge value - is considered valid, since
 *     the interpreter is unable to detect the error condition."*
 *
 * So a dynamic dimension can never be checked and a fixed one always can. An
 * index is judged when it is a literal, or a variable that can only ever hold
 * one number (`gdl/constants.ts`). The declarations carry both kinds of
 * dimension, one per axis:
 *
 *     DIM a[4]        fixed 4
 *     DIM a[]         dynamic
 *     DIM a[][2]      dynamic rows, fixed 2 columns
 *     DIM a[3][2]     fixed both
 *
 * Library part parameters that are arrays are deliberately *not* checked: the
 * guide states they "are dynamic by default", whatever size the parameter list
 * happens to show today.
 *
 * Two further checks read the same declarations from the other end.
 *
 * **An array referenced but never declared.** The guide is explicit about the
 * asymmetry between a parameter and a variable (§ DIM): *"Parameter arrays do
 * not have to be declared in the script and they are dynamic by default"*,
 * while *"the elements of the arrays can be referenced anywhere in the script
 * but if they are variables, only after the declaration."* So a subscripted
 * name that is neither a parameter, nor a global, nor `DIM`med anywhere in
 * reach is a leftover — nearly always a rename that missed a site, or a
 * parameter deleted from `paramlist.xml` while the script kept using it.
 *
 * **Every site is reported**, not just the first of each name. One missing
 * `DIM` is arguably one mistake, and reporting it once was the first thing
 * tried — but a squiggle that appears only on a name's *earliest* use reads as
 * the check not working at all, which is exactly how the project owner met it:
 * a line pasted into a script that already used the same undeclared array was
 * left clean. Each reference is its own failure at run time anyway.
 *
 * **Too many indices.** `DIM` fixes how many dimensions an array has, and GDL
 * has only one and two dimensional arrays. `DIM a[]` followed by `a[1][3]`
 * subscripts a row that was never declared. Fewer indices than declared is
 * fine and idiomatic — the guide allows `var2[i]` and bare `var2` for a
 * two-dimensional `var2`, meaning a row and the whole array — so only the
 * excess is reported.
 */

import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { GdlDocument } from '../gdl/analyzer';
import type { Token } from '../gdl/lexer';
import { lookupWithVariants } from '../gdl/keywords';
import { libPartFor, type LibPart } from '../gdl/libpart';
import { sharedScriptsFor, siblingScripts, type TextResolver } from '../gdl/masterScript';
import { constantNumbers } from '../gdl/constants';
import { assignmentAt, clauseStarts } from '../gdl/assignments';
import { binaryOperator } from './operators';

export const SOURCE = 'gdl';

/** A declared dimension: a fixed length, or null when dynamic. */
type Dimension = number | null;

interface ArrayDecl {
	readonly name: string;
	readonly dims: readonly Dimension[];
}

function isOp(tok: Token | undefined, text: string): boolean {
	return tok?.type === 'operator' && tok.text === text;
}

/** Index just past the `[...]` group that opens at `open`. */
function closeBracket(tokens: readonly Token[], open: number): number {
	let depth = 0;
	for (let i = open; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type !== 'operator') continue;
		if (t.text === '[') depth++;
		else if (t.text === ']') {
			depth--;
			if (depth === 0) return i + 1;
		}
	}
	return tokens.length;
}

/**
 * Reads the literal index inside `[from, to)`, or null when it is anything
 * else — a variable, an expression, a function call.
 */
function constantIndex(tokens: readonly Token[], from: number, to: number): number | null {
	let i = from;
	let sign = 1;
	if (isOp(tokens[i], '-')) {
		sign = -1;
		i++;
	} else if (isOp(tokens[i], '+')) {
		i++;
	}
	if (i !== to - 1 || tokens[i]?.type !== 'number') return null;
	const text = tokens[i].text;
	// Imperial and fractional literals are never sensible indices.
	if (!/^\d+$/.test(text)) return null;
	return sign * Number(text);
}

/** Parses `DIM a[4], b[][2]` into declarations. */
function parseDim(tokens: readonly Token[]): ArrayDecl[] {
	const decls: ArrayDecl[] = [];
	let i = 1;

	while (i < tokens.length) {
		const nameTok = tokens[i];
		if (nameTok.type !== 'identifier') {
			i++;
			continue;
		}
		i++;

		const dims: Dimension[] = [];
		while (isOp(tokens[i], '[')) {
			const end = closeBracket(tokens, i);
			// `[]` is dynamic; `[n]` is fixed; anything else is unknowable.
			dims.push(end === i + 2 ? null : constantIndex(tokens, i + 1, end - 1));
			i = end;
		}

		if (dims.length > 0) decls.push({ name: nameTok.text, dims });

		// Skip to the next comma-separated declaration.
		while (i < tokens.length && !isOp(tokens[i], ',')) i++;
		i++;
	}
	return decls;
}

/** Every array `DIM`med by a script, keyed on the lower-cased name. */
function declaredArrays(doc: GdlDocument): Map<string, ArrayDecl> {
	const arrays = new Map<string, ArrayDecl>();
	for (const stmt of doc.statements) {
		if (stmt.head !== 'dim') continue;
		for (const decl of parseDim(stmt.tokens)) arrays.set(decl.name.toLowerCase(), decl);
	}
	return arrays;
}

/**
 * The loosest bound any `DIM` in `docs` gives one axis of an array: null when
 * one of them leaves it dynamic.
 */
function widestBound(docs: readonly GdlDocument[], name: string, axis: number): Dimension {
	let widest = 0;
	for (const doc of docs) {
		for (const stmt of doc.statements) {
			if (stmt.head !== 'dim') continue;
			for (const decl of parseDim(stmt.tokens)) {
				if (decl.name.toLowerCase() !== name) continue;
				const bound = decl.dims[axis];
				if (typeof bound !== 'number') return null;
				widest = Math.max(widest, bound);
			}
		}
	}
	return widest;
}

/** "one", "two" — the guide has no other array shape to name. */
function dimensionWord(n: number): string {
	return n === 1 ? 'one' : n === 2 ? 'two' : String(n);
}

export function provideArrayDiagnostics(
	doc: GdlDocument,
	td: TextDocument,
	// Supplies unsaved editor text for the scripts that run ahead of this one;
	// defaulted so callers with nothing open fall back to what is on disk.
	resolve: TextResolver = () => undefined,
): Diagnostic[] {
	const diagnostics: Diagnostic[] = [];
	const arrays = new Map<string, ArrayDecl>();

	// Declarations arriving from elsewhere in the library part, plus the
	// parameter list. Outside an HSF folder neither can be read, and the
	// undeclared check stands down rather than guess — the same call
	// `labels.ts` makes about a master script it cannot find.
	const libpart = libPartFor(doc.uri);
	const inherited = new Map<string, ArrayDecl>();
	const shared = libpart ? sharedScriptsFor(doc.uri, resolve) : [];
	if (libpart) {
		for (const other of shared) {
			for (const [key, decl] of declaredArrays(other)) {
				if (!inherited.has(key)) inherited.set(key, decl);
			}
		}
	}

	const report = (
		tok: Token,
		length: number,
		message: string,
		severity: DiagnosticSeverity = DiagnosticSeverity.Error,
	) => {
		diagnostics.push({
			severity,
			range: { start: td.positionAt(tok.start), end: td.positionAt(tok.start + length) },
			message,
			source: SOURCE,
		});
	};

	// Built on the first variable index met, most scripts having none.
	let constants: Map<string, number> | undefined;

	/**
	 * The number a variable index stands for. Parameters and keywords get their
	 * values from outside the script, and outside a library part nothing says
	 * which names those are, so there the check stands down.
	 */
	const constantValue = (tok: Token): number | null => {
		if (!libpart || tok.type !== 'identifier' || tok.lower.includes('.')) return null;
		if (libpart.parameters.has(tok.lower) || lookupWithVariants(tok.text)) return null;
		if (!constants) {
			const writers = [doc, ...shared];
			// A master subroutine runs on behalf of whichever script jumped to
			// it, and reads what that script wrote.
			if (doc.script === '1d') writers.push(...siblingScripts(doc.uri, resolve));
			constants = constantNumbers(writers);
		}
		const value = constants.get(tok.lower);
		// A variable stuck at 0 is a counter whose increments were commented
		// out, its reads guarded by `IF n > 0` — not an index anyone runs.
		return value !== undefined && value !== 0 && Number.isInteger(value) ? value : null;
	};

	for (const stmt of doc.statements) {
		const toks = stmt.tokens;

		// A `DIM` re-declares, so a later one replaces the earlier bounds.
		if (stmt.head === 'dim') {
			for (const decl of parseDim(toks)) arrays.set(decl.name.toLowerCase(), decl);
			continue;
		}

		for (let i = 0; i < toks.length; i++) {
			const tok = toks[i];
			if (tok.type !== 'identifier' || !isOp(toks[i + 1], '[')) continue;

			// A dictionary member is not an array variable and is never `DIM`med
			// — the guide keeps the two apart outright ("Dictionary type variables
			// cannot be redeclared as arrays or vice versa"). It reaches us two
			// ways, because the lexer breaks a dotted path at a subscript:
			// `_trapezoid.start.vert[1]` arrives as one identifier holding dots,
			// while the `edge` of `pbuf.line[i].edge[j]` arrives on its own with
			// the `.` in front of it. 3392 corpus sites of the first shape and
			// 1416 of the second, none of them an array declaration's business.
			const dotted = tok.lower.includes('.') || isOp(toks[i - 1], '.');

			// A member is nobody's declaration, so it gets no bounds either — an
			// `edge` of a dictionary must not be measured against a `DIM edge[4]`
			// that happens to be in the same script.
			const decl = dotted ? undefined : (arrays.get(tok.lower) ?? inherited.get(tok.lower));
			let at = i + 1;

			for (let axis = 0; isOp(toks[at], '['); axis++) {
				const end = closeBracket(toks, at);
				const indexTok = toks[at + 1];
				const literal = constantIndex(toks, at + 1, end - 1);
				const index = literal ?? (end === at + 3 ? constantValue(indexTok) : null);
				// A variable is named beside the number it stands for.
				const via = literal === null ? ` (the value of \`${indexTok?.text}\`)` : '';

				// One index too many. Only a `DIM` in reach says how many an array
				// takes: a parameter array's are set in the dialog, and the guide
				// warns that a `CALL` may hand it "an array with arbitrary
				// dimensions" anyway, so `paramlist.xml` cannot settle this.
				if (decl && axis >= decl.dims.length) {
					report(
						toks[at],
						toks[end - 1].end - toks[at].start,
						`\`${decl.name}\` is declared with ${dimensionWord(decl.dims.length)} ` +
							`dimension${decl.dims.length === 1 ? '' : 's'}, so it takes ` +
							`${dimensionWord(decl.dims.length)} ${decl.dims.length === 1 ? 'index' : 'indices'}, not ${axis + 1}.`,
					);
					at = end;
					continue;
				}

				if (index !== null && indexTok) {
					const span = toks[end - 2].end - indexTok.start;
					const axisName = decl && decl.dims.length > 1 ? ` on dimension ${axis + 1}` : '';

					if (index < 1) {
						report(
							indexTok,
							span,
							`Array indices start at 1 in GDL, so \`${tok.text}[${index}]\`${via} does not exist.`,
						);
					} else {
						// Only a fixed dimension has a bound worth checking;
						// a dynamic one grows to fit whatever it is given.
						// A named index reaches subroutines whose `DIM` runs first
						// but stands further down, so it is measured against the
						// widest of them rather than the latest in source order.
						const bound =
							literal !== null || !decl
								? decl?.dims[axis]
								: widestBound([doc, ...shared], tok.lower, axis);
						if (typeof bound === 'number' && index > bound) {
							report(
								indexTok,
								span,
								`\`${decl!.name}\` is declared with ${bound} element${bound === 1 ? '' : 's'}${axisName}, ` +
									`so index ${index}${via} is out of bounds.`,
							);
						}
					}
				}

				at = end;
			}

			// A parameter needs no `DIM` — but only an *array* parameter does.
			// `paramlist.xml` says which: an array carries `<ArrayValues>` and
			// a scalar does not, and that is a categorical fact about the
			// declaration rather than a size, so it is safe to read where the
			// dimension counts are not. A scalar subscripted anyway is the same
			// leftover as a name that does not exist at all.
			const param = libpart?.parameters.get(tok.lower);

			if (
				!decl &&
				libpart &&
				!dotted &&
				!param?.dimensions &&
				// A good few globals are arrays — `RAIL_COMPONENTS`,
				// `STAIR2D_BREAKMARK_GEOM`, 1388 corpus sites in 89 files — and
				// none of them is ever declared. The table also catches `RANGE[0,
				// 1]`, a `VALUES` sub-clause that is no subscript at all, and the
				// `ac_`/`ifc_` fixed parameters the vendored list knows about but
				// this part's own list may not — Archicad owns those names, so
				// they are never ours to judge.
				!lookupWithVariants(tok.text)
			) {
				report(
					tok,
					tok.end - tok.start,
					param
						? `\`${tok.text}\` is subscripted, but \`${libpart.name}\` declares it as a ` +
								`plain ${param.typeLabel} parameter, not an array.`
						: `\`${tok.text}\` is subscripted but never declared: no \`DIM\` reaches ` +
								`this script, and \`${libpart.name}\` has no parameter of that name.`,
					// A warning rather than an error: the declaration could still be
					// arriving by a route this server cannot see, and a wrong hard
					// error on working code is worse than a soft one on a leftover.
					DiagnosticSeverity.Warning,
				);
			}

			i = at - 1;
		}
	}

	// Every declaration in reach, whatever its place in the file: source order
	// is not execution order once `GOSUB` is in play, and a name is an array
	// for the whole script once it is `DIM`med anywhere in it.
	const everywhere = new Map(inherited);
	for (const [key, decl] of declaredArrays(doc)) everywhere.set(key, decl);
	checkWholeArrays(doc, everywhere, libpart, report);

	return diagnostics;
}

/**
 * Whole-array references where one value is wanted.
 *
 * The guide (§ DIM): *"Writing the array name without actual indices means
 * referencing the whole array (or a line of a two-dimensional array) which is
 * accepted in some cases (CALL, PRINT, LET, PUT, REQUEST, INPUT, OUTPUT, SPLIT
 * statements)."* Confirmed and widened by the project owner: a whole array
 * expands wherever values are given *as a list* — a command's arguments, so
 * every geometry command too, `VALUES`, `PUT`, a `CALL`'s parameters. What is
 * left is an expression, which wants exactly one value:
 *
 *     arr_b[arr_a]          <- an index
 *     x = arr_a + 1         <- an operand
 *     IF arr_a THEN         <- a condition
 *
 * So the check asks the question from the other end — not "is this a list?",
 * which would need every command's syntax, but "is this an expression?", which
 * the tokens either side of the name answer on their own. A name standing alone
 * between commas, or alone on the right of an assignment, is never judged.
 */

/** Functions documented as taking a whole array, or writing one back. */
const WHOLE_ARRAY_FUNCTIONS = new Set([
	'vardim1', 'vardim2',
	'request', 'split', 'input', 'libraryglobal', 'application_query',
	// An add-on's arguments are its own business, and the corpus hands it
	// whole arrays to fill — 38 calls in 11 files, `_resPolyIDArray` and kin.
	'callfunction',
]);

/** Words a condition or a loop bound stands next to. */
const CONDITION_BEFORE = new Set(['if', 'while', 'until', 'to', 'step', 'goto', 'gosub', 'not']);
const CONDITION_AFTER = new Set(['then', 'do', 'to', 'step', 'goto', 'gosub']);

type Reporter = (tok: Token, length: number, message: string, severity?: DiagnosticSeverity) => void;

/**
 * Indices of every `=` in the statement that assigns rather than compares —
 * a clause opening `x =`, `LET x =`, `FOR i =`, and the `name = value` pairs of
 * a `PARAMETERS` list (the macro's or this part's own) or of a material's
 * `ADDITIONAL_DATA`, which hands whole colour arrays over the same way —
 * `C4D_ChCol_Color = tmp_C4D_ChCol_Color`, 37 times in two corpus parts. Every
 * other `=` asks a question, and a whole array cannot be one side of one.
 */
const PAIR_LISTS = new Set(['parameters', 'additional_data', 'returned_parameters']);

function assigningEquals(toks: readonly Token[]): Set<number> {
	const found = new Set<number>();
	const at = (i: number) => {
		const a = assignmentAt(toks, i);
		if (a) found.add(a.eq);
	};
	for (const start of clauseStarts(toks)) {
		at(start);
		const word = toks[start];
		if (word?.type === 'identifier' && (word.lower === 'let' || word.lower === 'for')) at(start + 1);
	}
	let inParameters = false;
	for (let i = 0; i < toks.length; i++) {
		const t = toks[i];
		if (t.type === 'identifier' && PAIR_LISTS.has(t.lower)) {
			inParameters = t.lower !== 'returned_parameters';
			if (inParameters) at(i + 1);
			continue;
		}
		if (!inParameters) continue;
		if (t.type === 'identifier' && t.lower === 'all') at(i + 1);
		else if (isOp(t, ',')) at(i + 1);
	}
	return found;
}

/** For each token, the index of the innermost bracket around it, or -1. */
function enclosingBrackets(toks: readonly Token[]): number[] {
	const out: number[] = [];
	const stack: number[] = [];
	for (let i = 0; i < toks.length; i++) {
		const t = toks[i];
		if (t.type === 'operator' && (t.text === ')' || t.text === ']')) stack.pop();
		out.push(stack.length ? stack[stack.length - 1] : -1);
		if (t.type === 'operator' && (t.text === '(' || t.text === '[')) stack.push(i);
	}
	return out;
}

/** Why a whole array cannot stand where it does, or undefined when it can. */
function expressionContext(
	toks: readonly Token[],
	from: number,
	to: number,
	opener: number,
	assigns: ReadonlySet<number>,
): string | undefined {
	if (opener >= 0) {
		const open = toks[opener];
		if (open.text === '[') return 'an index';
		const callee = toks[opener - 1];
		if (callee?.type === 'identifier') {
			const kw = lookupWithVariants(callee.text);
			const base = callee.lower.replace(/\{\d+\}$/, '');
			if (kw?.kind === 'function' && !WHOLE_ARRAY_FUNCTIONS.has(base)) {
				return `an argument of \`${callee.text.toUpperCase()}\``;
			}
		} else if (!(callee?.type === 'operator' && callee.text === ']')) {
			// A bare paren groups an expression.
			return 'a bracketed expression';
		}
	}

	const prev = toks[from - 1];
	const next = toks[to];
	const operatorAt = (tok: Token | undefined, index: number) =>
		binaryOperator(tok) !== undefined && !(tok!.text === '=' && assigns.has(index));

	if (operatorAt(prev, from - 1) || operatorAt(next, to)) return 'an operand';
	if (prev?.type === 'identifier' && CONDITION_BEFORE.has(prev.lower)) return 'a condition';
	if (next?.type === 'identifier' && CONDITION_AFTER.has(next.lower)) return 'a condition';
	return undefined;
}

function checkWholeArrays(
	doc: GdlDocument,
	declared: ReadonlyMap<string, ArrayDecl>,
	libpart: LibPart | undefined,
	report: Reporter,
): void {
	for (const stmt of doc.statements) {
		if (stmt.head === 'dim') continue;
		const toks = stmt.tokens;
		let assigns: Set<number> | undefined;
		let brackets: number[] | undefined;

		for (let i = 0; i < toks.length; i++) {
			const tok = toks[i];
			if (tok.type !== 'identifier') continue;
			// A dict member is not an array variable — see the undeclared check.
			if (tok.lower.includes('.') || isOp(toks[i - 1], '.')) continue;

			// How many indices make one value: a `DIM` in reach says, while an
			// array parameter is only ever judged bare. `paramlist.xml` may say
			// whether a name is an array, but not how many dimensions it has once
			// a `CALL` hands it "an array with arbitrary dimensions" — the rule
			// the too-many-indices check obeys above, so `p[i]` on a parameter is
			// never taken for a row. A name the keyword table owns is skipped:
			// Archicad's array globals are never ours to judge.
			const decl = declared.get(tok.lower);
			const rank =
				decl?.dims.length ??
				(!lookupWithVariants(tok.text) && libpart?.parameters.get(tok.lower)?.dimensions ? 1 : undefined);
			if (!rank) continue;

			let end = i + 1;
			let indices = 0;
			while (isOp(toks[end], '[')) {
				end = closeBracket(toks, end);
				indices++;
			}
			if (indices >= rank) continue;

			assigns ??= assigningEquals(toks);
			brackets ??= enclosingBrackets(toks);
			const context = expressionContext(toks, i, end, brackets[i], assigns);
			if (context) {
				const shown = toks.slice(i, end).map((t) => t.text).join('');
				report(
					tok,
					toks[end - 1].end - tok.start,
					indices === 0
						? `\`${tok.text}\` is a whole array, which cannot stand as ${context}: ` +
								`write \`${tok.text}${'[…]'.repeat(rank)}\` for an element. A whole array is ` +
								`only accepted as an item of a list — a command's arguments, \`PUT\`, \`VALUES\`, a \`CALL\`.`
						: `\`${shown}\` is a whole row of the two-dimensional array \`${tok.text}\`, which ` +
								`cannot stand as ${context}: write \`${shown}[…]\` for an element.`,
				);
			}
			// Step past the name only: its own subscripts may hold a bare array.
		}
	}
}
