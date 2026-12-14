/**
 * Variables that can only ever hold one number.
 *
 *     VAR = 3
 *     dim myarr[2]
 *     myarr[VAR] = 41        <- as out of bounds as `myarr[3]`
 *
 * This is for diagnostics, so it is stricter than `literals.ts`, which feeds
 * completions: **every** write to the name, by any route, must give it the same
 * number. A second value, an expression naming anything, a `FOR` counter, a
 * subscripted or member write, or a call that fills the name in (`REQUEST`,
 * `RETURNED_PARAMETERS` …) disqualifies it for good.
 *
 * Neither source order nor branches are considered. A name read before its one
 * assignment, or outside the branch holding it, reads as 0 rather than the
 * constant — which is no valid index either.
 */

import type { GdlDocument } from './analyzer';
import { foldConstant } from './arguments';
import { claimedNames } from './assignments';
import type { Token } from './lexer';
import { nameUsage, variableKey } from './usage';

/** The tokens from just after an `=` to where the next clause starts. */
function valueAfter(toks: readonly Token[], eq: number): readonly Token[] {
	let end = eq + 1;
	while (end < toks.length && toks[end].lower !== 'then' && toks[end].lower !== 'else') end++;
	return toks.slice(eq + 1, end);
}

/**
 * The constants across `docs`, keyed on the lower-cased name. `docs` must be
 * every script that can write the names being asked about.
 */
export function constantNumbers(docs: readonly GdlDocument[]): Map<string, number> {
	const values = new Map<string, number>();
	const varying = new Set<string>();

	for (const doc of docs) {
		for (const [key, entry] of nameUsage(doc)) if (entry.writtenBack) varying.add(key);

		for (const stmt of doc.statements) {
			for (const claim of claimedNames(stmt)) {
				const key = variableKey(claim.token);
				const bare =
					!claim.isLoopVariable &&
					claim.token.lower === key &&
					stmt.tokens[claim.eq - 1] === claim.token;
				const value = bare ? foldConstant(valueAfter(stmt.tokens, claim.eq)) : undefined;

				if (value === undefined || (values.has(key) && values.get(key) !== value)) varying.add(key);
				else values.set(key, value);
			}
		}
	}

	for (const key of varying) values.delete(key);
	return values;
}
