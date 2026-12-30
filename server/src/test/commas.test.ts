/**
 * Comma checks.
 *
 * Both checks report nothing at all across the 2400-file corpus, so these tests
 * carry the whole burden of proving they still fire on the mistakes they exist
 * to catch. The "not flagged" cases are the legal shapes that forced each
 * exception; treat any new one as a bug report.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyze } from '../gdl/analyzer';
import { provideCodeActions } from '../providers/codeActions';
import { provideCommaDiagnostics } from '../providers/commas';

const URI = 'file:///Obj/scripts/3d.gdl';

function check(text: string): string[] {
	const td = TextDocument.create(URI, 'gdl-hsf', 1, text);
	return provideCommaDiagnostics(analyze(URI, text), td).map((d) => d.message);
}

// --- missing commas ---------------------------------------------------------

test('two values side by side in a list are flagged', () => {
	assert.deepEqual(check('put 0.815, 0.1649 0.1650, 1'), [
		'Missing comma between `0.1649` and `0.1650`.',
	]);
	// `ADD2 x, y` takes two arguments, so this drops one.
	assert.deepEqual(check('add2 xOffset yOffset'), [
		'Missing comma between `xOffset` and `yOffset`.',
	]);
	assert.deepEqual(check('put a, b c, d'), ['Missing comma between `b` and `c`.']);
});

test('a command followed by its first argument is not a missing comma', () => {
	assert.deepEqual(check('material gs_mat'), []);
	assert.deepEqual(check('resol 48'), []);
	assert.deepEqual(check('group "Bell"'), []);
});

test('statement syntax words never look like a missing comma', () => {
	assert.deepEqual(check('for i = 1 to 6 step 2'), []);
	assert.deepEqual(check('if a then addx 1'), []);
	assert.deepEqual(check('call "macro" parameters all'), []);
	assert.deepEqual(check('model solid'), []);
	assert.deepEqual(check('set style "big"'), []);
});

test('commands that run their name into the list are exempt — once', () => {
	assert.deepEqual(check('values "gs_leaf_thk" 0.01, 0.03, custom'), []);
	assert.deepEqual(check('define material "Cover white" 4, 0.95, 0.95, 0.95'), []);
	assert.deepEqual(check('textblock "tb" 0, 7, 0, 1'), []);
	// The name may itself be an expression.
	assert.deepEqual(check('textblock "tb" + styleName width, anchor, 1'), []);
	assert.deepEqual(check('paragraph k * 10 + i 1, 0, 0'), []);
	// ...but a second gap in the same list is still a mistake.
	assert.deepEqual(check('values "thk" 0.01 0.03, 0.05'), [
		'Missing comma between `0.01` and `0.03`.',
	]);
});

test('each clause of a single-line IF is measured separately', () => {
	assert.deepEqual(check('if n > 0 then values "s" a else values "s" b'), []);
});

// --- empty arguments --------------------------------------------------------

const EMPTY = 'Empty argument — two commas with nothing between them.';

test('two commas with nothing between them are flagged', () => {
	// Reported by the project owner, `Checkbox AOL/2d.gdl`.
	assert.deepEqual(
		check(
			'put \\\n' +
				'\t\t\t_do, 0, 0,\n' +
				'\t\t\tA, A-_do, 0,\n' +
				'\t\t\tA, 0,, 0,\n' +
				'\t\t\t0, 0, 0\n',
		),
		[EMPTY],
	);
	assert.deepEqual(check('add2 1, , 2'), [EMPTY]);
	assert.deepEqual(check('x = max(a,,b)'), [EMPTY]);
	assert.deepEqual(check('if a then put 1,,2'), [EMPTY]);
	assert.deepEqual(check('put 1,\n\t,2'), [EMPTY]);
});

test('an empty argument is an error, the object failing to run', () => {
	const text = 'put 1,,2';
	const td = TextDocument.create(URI, 'gdl-hsf', 1, text);
	const [d] = provideCommaDiagnostics(analyze(URI, text), td);
	assert.equal(d.severity, DiagnosticSeverity.Error);
});

test('a macro called with bare values may skip one', () => {
	// The guide's own example: the gap takes the parameter's default.
	assert.deepEqual(check('call "leg" 2, , 5'), []);
	assert.deepEqual(check('leg 2, , 5'), []);
	assert.deepEqual(check('if a then leg 2, , 5'), []);
});

test('an open-ended RANGE is not an empty argument', () => {
	assert.deepEqual(check('values "a" range[,] step 0, 0.5'), []);
	assert.deepEqual(check('values "a" range( , hi)'), []);
});

// --- argument count ---------------------------------------------------------

test('a comma lost beside a minus is found by the argument count', () => {
	// `arrow_y -len_arrow` is a subtraction to the parser, so only the count
	// (Spannrichtung AOL/2d.gdl) gives it away.
	assert.deepEqual(check('hotline2 -len_arrow, arrow_y -len_arrow, 0 : unID=unID+1'), [
		'`HOTLINE2` takes at least 4 arguments, this has 3 — a comma may be missing ' +
			'before `-len_arrow`, which reads as a subtraction from `arrow_y`.',
	]);
	// No spaced sign to blame: the command itself is marked.
	assert.deepEqual(check('line2 0, 0, 1'), ['`LINE2` takes at least 4 arguments, this has 3.']);
	assert.deepEqual(check('if a then add2 x'), ['`ADD2` takes at least 2 arguments, this has 1.']);
});

test('a complete argument list is not short', () => {
	assert.deepEqual(check('hotline2 -len_arrow, arrow_y, -len_arrow, 0 : unID=unID+1'), []);
	assert.deepEqual(check('hotline2 a, b, c, d, unID'), []);
	assert.deepEqual(check('line2 0, 0, f(1, 2), -x'), []);
	assert.deepEqual(check('rotz -90 -teilung / 2'), []);
	assert.deepEqual(check('x = a -0.0025'), []);
});

test('USE and GET stand for several values', () => {
	// Freiformfenster AOL/2d.gdl
	assert.deepEqual(check('line2 use(4)'), []);
	assert.deepEqual(check('hotspot2 get(2)'), []);
});

// --- trailing commas --------------------------------------------------------

test('a comma that swallows the following command is flagged', () => {
	// `MATERIAL` never runs: the comma glued it onto the PUT argument list.
	assert.deepEqual(check('put 1, 2, 3,\nmaterial wood'), [
		'Trailing comma — `material` on the next line reads as another argument rather than a new statement.',
	]);
	assert.match(check('hotspot2 0, 0,\npen 3')[0], /Trailing comma/);
});

test('an ordinary wrapped argument list is not flagged', () => {
	assert.deepEqual(check('put 0.815, 0.1649,\n\t0.833, 0.2039'), []);
	assert.deepEqual(check('revolve nsp / 3, 360, 1 + 2,\n\tget(nsp)'), []);
});

test('clause keywords may legitimately open a continuation line', () => {
	// Every one of these was a false positive on the corpus. (`USE (n)` is how
	// the guide spells it; the corpus never writes `USE 4` without brackets.)
	assert.deepEqual(check('poly2_b nsp / 3, 1 + 2,\n\tuse(4)'), []);
	assert.deepEqual(check('prism_ n, h,\n\tnsp'), []);
	assert.deepEqual(check('define material "m", 0,\n\tadditional_data "x", 1'), []);
	assert.deepEqual(check('values "thk" 0.01, 0.03,\n\tcustom'), []);
});

test('a macro call listing named arguments per line is not flagged', () => {
	assert.deepEqual(
		check('call "BasicGeometry" parameters iFunction = 1,\n\tpolygon = poly,\n\tlineA = ln'),
		[],
	);
	// A macro parameter may be named after a command and may be a whole path;
	// the `=` is what tells an argument name from the command it looks like.
	assert.deepEqual(check('call "m" parameters a = 1,\n\tmaterial = 3,\n\tpen = 4'), []);
	assert.deepEqual(check('call "m" parameters a = 1,\n\tstyle[1] = 3,\n\tgroup.pen = 4'), []);
});

test('a trailing comma ending a macro call is flagged', () => {
	// Reported by the project owner: the comma after the last named argument
	// swallows `DEL 1`, so the transformation is never popped.
	assert.deepEqual(
		check(
			'call "aolm_tap_handle",\n\tparameters all,\n\t\ti_style = i_tap_style,' +
				'\n\t\ttap_depth = height_handle,\ndel 1',
		),
		[
			'Trailing comma — `del` on the next line reads as another argument rather than a new statement.',
		],
	);
});

// --- stranded arguments -----------------------------------------------------

test('a list left standing by a missing comma is flagged', () => {
	// The comma after `_prf[ii + 2]` is missing, so the statement ends there and
	// `_srf` — a name and nothing else — is left as a statement of its own.
	assert.deepEqual(check('put \\\n\t_prf[ii],\n\t_prf[ii + 1],\n\t_prf[ii + 2]\n\t_srf'), [
		'Missing comma — `_srf` on the next line reads as a statement of its own rather than the next argument.',
	]);
	assert.deepEqual(check('prism_ 3, 0.4,\n\t0, 0, s\n\t1, 1, s'), [
		'Missing comma — `1` on the next line reads as a statement of its own rather than the next argument.',
	]);
});

test('a stranded row spelt with parameter-buffer values is still a row', () => {
	// Reported by the project owner. `NSP`, `GET (n)` and `USE (n)` read the
	// parameter buffer and are values, not commands — but the keyword list files
	// them under "memory-related" next to `PUT`, and while the table typed them
	// `statement` this row read as one and the missing comma went unseen.
	assert.deepEqual(
		check('poly2_b \tnsp/3, mask\r\n\t\t\t\tgs_cont_pen, gs_cont_pen,\r\n\t\t\t\tget(nsp)'),
		[
			'Missing comma — `gs_cont_pen` on the next line reads as a statement of its own rather than the next argument.',
		],
	);
	assert.deepEqual(check('prism_ nsp/3, h\n\tuse(3), nsp'), [
		'Missing comma — `use` on the next line reads as a statement of its own rather than the next argument.',
	]);
	// A value that *is* a keyword — `PI`, `REQUEST (…)` — is a row all the same.
	assert.deepEqual(check('put 1, 2\n\tpi, request ("Name_of_material", i, s)'), [
		'Missing comma — `pi` on the next line reads as a statement of its own rather than the next argument.',
	]);
	// Adjacent values inside a line: a buffer read counts as a value there too.
	assert.deepEqual(check('put nsp 3'), ['Missing comma between `nsp` and `3`.']);
});

test('every stranded row of a coordinate list is reported', () => {
	// The stranded remains of a list can strand the next row in turn, so two
	// missing commas must give two reports rather than one.
	assert.deepEqual(check('prism_ 3, 0.4,\n\t0, 0, s\n\t1, 1, s\n\t2, 2, s').length, 2);
});

test('a correctly wrapped list is not flagged', () => {
	assert.deepEqual(check('prism_ 3, 0.4,\n\t0, 0, s,\n\t1, 1, s'), []);
	// The next line is a command, so nothing was stranded.
	assert.deepEqual(check('put 1, 2, 3\naddz 1'), []);
	assert.deepEqual(check('put 1, 2, 3\nx = 4'), []);
	assert.deepEqual(check('put 1, 2, 3\n"routine":'), []);
});

test('DEFINE lines in a row are commands, not stranded values', () => {
	// The keyword table indexes `DEFINE STYLE{2}` whole, so `DEFINE` on its own
	// is not a keyword — which made a run of them read as two lists of values.
	assert.deepEqual(check('define style{2} "a" f, s, 0\ndefine style{2} "b" f, s, 1'), []);
	assert.deepEqual(check('define material "m" 4, 0.95, 0.95\ndefine material "n" 4, 0.5, 0.5'), []);
});

test('a PARAGRAPH body is written as bare values by design', () => {
	assert.deepEqual(
		check('paragraph "p" 2, 0, 0, 0, 1\n\tpen 3\n\tstr(x, 1, 0)\n\t"\\n"\n\tname[i]\nendparagraph'),
		[],
	);
});

test('a gap in the text is too weak a signal to judge', () => {
	// A blank or commented-out line between the two is not the shape a dropped
	// comma leaves behind.
	assert.deepEqual(check('put 1, 2, 3\n\nfoo'), []);
	assert.deepEqual(check('put 1, 2, 3\n! note\nfoo'), []);
	// `MATERIAL` takes one argument and could never have continued, so telling
	// anyone to put a comma after it would be wrong.
	assert.deepEqual(check('material gs_mat\nfoo'), []);
});

// --- a VALUES that stops at its name -----------------------------------------

const NAKED =
	'`VALUES{2}` lists no values — the statement ends after the name. ' +
	'To continue it on the next line, end this one with `,` or `\\`.';

test('a VALUES ending at the name is flagged', () => {
	const src = 'values{2} "AC_TitleFitMode"\n\tFIT_DRAWING, str_title_fit[1],\n\tFIT_LAYOUT,\tstr_title_fit[2]';
	assert.deepEqual(check(src), [NAKED]);
	assert.deepEqual(check('values{2} "AC_TitleFitMode" ! note'), [NAKED]);
	assert.equal(check('values "gs_leaf_thk"').length, 1);
	assert.equal(check('if a then values{2} "x" else values{2} "y" 1, `one`').length, 1);
	assert.equal(check('if a then values{2} "x" 1, `one` else values{2} "y"').length, 1);
});

function fixed(text: string): string | undefined {
	const td = TextDocument.create(URI, 'gdl-hsf', 1, text);
	const [d] = provideCommaDiagnostics(analyze(URI, text), td);
	const [action] = provideCodeActions(URI, [d]);
	const edits = action?.edit?.changes?.[URI];
	return edits && TextDocument.applyEdits(td, edits);
}

test('the quick fix adds the comma, ahead of any comment', () => {
	assert.equal(fixed('values{2} "x"\n\tA, b[1]'), 'values{2} "x",\n\tA, b[1]');
	assert.equal(fixed('values{2} "x" ! note\n\tA, b[1]'), 'values{2} "x", ! note\n\tA, b[1]');
	assert.equal(fixed('values "x"\n\n\trange [0, 1]'), 'values "x",\n\n\trange [0, 1]');
	assert.deepEqual(check(fixed('values{2} "x"\n\t1, `one`')!), []);
});

test('no quick fix where a comma would swallow a command', () => {
	assert.equal(fixed('values{2} "x"'), undefined);
	assert.equal(fixed('values{2} "x"\nendif'), undefined);
	assert.equal(fixed('values{2} "x"\nlock "y"'), undefined);
	assert.equal(fixed('values{2} "x"\na = 1'), undefined);
	assert.equal(fixed('values{2} "x" : y'), undefined);
	assert.equal(fixed('if a then values "x" else values "y" 1\n2, 3'), undefined);
});

test('no quick fix where the line would pass 255 characters', () => {
	const long = (n: number) => `values "${'x'.repeat(n - 'values ""'.length)}"\n\t1, 2`;
	assert.ok(fixed(long(254)));
	assert.equal(fixed(long(255)), undefined);
});

test('a VALUES with its list, however it is joined, is not flagged', () => {
	assert.deepEqual(check('values{2} "AC_TitleFitMode",\n\tFIT_DRAWING, str_title_fit[1]'), []);
	assert.deepEqual(check('values{2} "AC_TitleFitMode" \\\n\tFIT_DRAWING, str_title_fit[1]'), []);
	assert.deepEqual(check('values "gs_leaf_thk" custom'), []);
	assert.deepEqual(check('values "gs_leaf_thk" range [0, 1]'), []);
	assert.deepEqual(check('values{2} "iMidGeometry" aMidGeometry, sMidGeometry'), []);
});

