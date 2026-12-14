/**
 * Array bounds checks.
 *
 * Like the comma checks, this reports nothing across the whole corpus, so these
 * tests are the only proof it works. The "no diagnostic" cases encode the two
 * things that make GDL arrays awkward: dynamic dimensions grow to fit any
 * index, and only constant indices can be judged at all.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { URI as Uri } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyze } from '../gdl/analyzer';
import { provideArrayDiagnostics } from '../providers/arrays';

const URI = 'file:///Obj/scripts/3d.gdl';

function check(text: string): string[] {
	const td = TextDocument.create(URI, 'gdl-hsf', 1, text);
	return provideArrayDiagnostics(analyze(URI, text), td).map((d) => d.message);
}

// The undeclared check needs a real library part on disk: `paramlist.xml` says
// which names are parameters, and the master script is where a shared `DIM`
// lives. `TestObject` supplies both — `aSegmentWidths` is an array parameter
// and `1d.gdl` declares `gSegmentLengths[]`.
const FIXTURES = join(__dirname, '..', '..', '..', 'TestObject');
const partUri = (script: string) =>
	Uri.file(join(FIXTURES, 'TestObject', 'scripts', script)).toString();

function checkInPart(text: string, script = '3d.gdl'): string[] {
	const uri = partUri(script);
	const td = TextDocument.create(uri, 'gdl-hsf', 1, text);
	return provideArrayDiagnostics(analyze(uri, text), td).map((d) => d.message);
}

test('writing past a fixed dimension is an error', () => {
	assert.deepEqual(check('dim a[4]\na[5] = 1'), [
		'`a` is declared with 4 elements, so index 5 is out of bounds.',
	]);
	// Reading is checked too — the guide says fixed dimensions are validated.
	assert.deepEqual(check('dim a[4]\nx = a[5]'), [
		'`a` is declared with 4 elements, so index 5 is out of bounds.',
	]);
});

test('the last valid cell is accepted', () => {
	assert.deepEqual(check('dim a[4]\na[4] = 1'), []);
	assert.deepEqual(check('dim a[3][2]\na[3][2] = 1'), []);
});

test('indices below 1 never exist', () => {
	// GDL arrays are 1-based, so this holds even for a dynamic array.
	assert.match(check('dim a[4]\na[0] = 1')[0], /indices start at 1/);
	assert.match(check('dim a[]\na[0] = 1')[0], /indices start at 1/);
	assert.match(check('dim a[4]\na[-1] = 1')[0], /indices start at 1/);
	// And even for an array we never saw declared.
	assert.match(check('x = someArray[0]')[0], /indices start at 1/);
});

test('dynamic dimensions have no upper bound', () => {
	assert.deepEqual(check('dim a[]\na[999] = 1'), []);
	assert.deepEqual(check('dim a[][]\na[99][99] = 1'), []);
});

test('each dimension is checked against its own bound', () => {
	assert.deepEqual(check('dim a[][2]\na[99][3] = 1'), [
		'`a` is declared with 2 elements on dimension 2, so index 3 is out of bounds.',
	]);
	assert.deepEqual(check('dim a[3][2]\na[4][1] = 1'), [
		'`a` is declared with 3 elements on dimension 1, so index 4 is out of bounds.',
	]);
});

test('a computed index cannot be judged', () => {
	assert.deepEqual(check('dim a[4]\na[i] = 1'), []);
	assert.deepEqual(check('dim a[4]\nfor i = 1 to 9\n\ta[i] = 1\nnext i'), []);
	assert.deepEqual(check('dim a[4]\na[n + 1] = 1'), []);
});

test('several arrays may be declared in one DIM', () => {
	assert.deepEqual(check('dim a[4], b[2]\nb[3] = 1'), [
		'`b` is declared with 2 elements, so index 3 is out of bounds.',
	]);
	assert.deepEqual(check('dim a[4], b[2]\na[4] = 1'), []);
});

test('a later DIM replaces the earlier bounds', () => {
	// The standard reset idiom, which also drops the fixed size.
	assert.deepEqual(check('dim a[4]\ndim a[]\na[9] = 1'), []);
	assert.deepEqual(check('dim a[]\ndim a[2]\na[9] = 1'), [
		'`a` is declared with 2 elements, so index 9 is out of bounds.',
	]);
});

test('parameter arrays are left alone', () => {
	// The guide: library part parameter arrays "are dynamic by default",
	// whatever size the parameter list currently shows.
	assert.deepEqual(check('x = ac_corner_offsets[7]'), []);
});

test('an array that was never declared is reported', () => {
	// The shape the corpus actually holds: a rename left `pos_drain` behind
	// while the parameter list moved on to `pos_drain_x` / `pos_drain_y`.
	const message =
		'`pos_drain` is subscripted but never declared: no `DIM` reaches this script, ' +
		'and `TestObject` has no parameter of that name.';
	assert.deepEqual(checkInPart('circle2 pos_drain[1], 0.02'), [message]);
	// It is the same mistake wherever the subscript sits, and a command wrapped
	// around it changes nothing — the whole statement is walked, as in
	// `groups.ts` and `labels.ts`, not just its head.
	assert.deepEqual(checkInPart('add pos_def_x + pos_drain[1], 0, zzyzx'), [message]);
	assert.deepEqual(checkInPart('if a then add pos_drain[1], 0, 0'), [message]);
});

test('every site is reported, not just the first', () => {
	// Reporting once per name was tried first and read as the check not
	// working: a line pasted below an earlier use of the same array was left
	// clean. `Waschbecken AOL/3d.gdl` is exactly that shape, its second
	// `pos_drain` sitting a hundred lines under the first.
	assert.equal(checkInPart('z[1] = 0\nz[2] = 1').length, 2);
	// Two on one line are two subscripts and get one each.
	assert.equal(checkInPart('z[n] = z[1]').length, 2);
});

test('every declaration in reach silences it', () => {
	assert.deepEqual(checkInPart('dim mine[4]\nmine[2] = 1'), []);
	// Declared by the master script, which runs ahead of this one.
	assert.deepEqual(checkInPart('gSegmentLengths[2] = 1'), []);
	// An array parameter needs no declaration at all.
	assert.deepEqual(checkInPart('x = aSegmentWidths[2]'), []);
	// Nor does a global — plenty of them are arrays.
	assert.deepEqual(checkInPart('x = RAIL_COMPONENTS[1]'), []);
});

test('a dictionary member is not an undeclared array', () => {
	// The guide keeps the two apart: a dictionary "cannot be redeclared as an
	// array or vice versa", so no `DIM` is ever missing here. Both spellings
	// occur, because the lexer breaks a dotted path at a subscript.
	assert.deepEqual(checkInPart('_trapezoid.start.vert[1] = 0'), []);
	assert.deepEqual(checkInPart('x = pbuf.line[i].edge[j].x'), []);
});

test('a VALUES range clause is not a subscript', () => {
	// `RANGE[0, 1]` reads exactly like an array reference. It is a keyword,
	// which is what keeps it out.
	assert.deepEqual(checkInPart('values "iDetailLevel" range[0, 3]', 'vl.gdl'), []);
});

test('outside a library part the check stands down', () => {
	// Without `paramlist.xml` a parameter cannot be told from a typo, and the
	// master script cannot be found either — so nothing here is knowable.
	assert.deepEqual(check('pos_drain[1] = 2'), []);
});

test('more indices than the array has dimensions is an error', () => {
	assert.deepEqual(check('dim myarray[]\nmyarray[1][3] = 1'), [
		'`myarray` is declared with one dimension, so it takes one index, not 2.',
	]);
	assert.deepEqual(check('dim a[3][2]\nx = a[1][2][1]'), [
		'`a` is declared with two dimensions, so it takes two indices, not 3.',
	]);
	// It is reported at every site, unlike the missing declaration: each
	// surplus index is its own typo rather than one absent statement.
	assert.equal(check('dim a[]\na[1][1] = 1\na[2][2] = 1').length, 2);
});

test('fewer indices than declared is idiomatic', () => {
	// The guide allows `var2[i]` and bare `var2` for a two-dimensional array,
	// meaning one row and the whole table.
	assert.deepEqual(check('dim a[3][2]\nx = a[1]'), []);
	assert.deepEqual(check('dim a[3][2]\nput a'), []);
});

test('a dimension count is only ever taken from a DIM', () => {
	// A parameter array's dimensions come from the dialog, and the guide warns
	// a CALL may hand it "an array with arbitrary dimensions" — so
	// `paramlist.xml` cannot settle how many indices are right.
	assert.deepEqual(checkInPart('x = aSegmentWidths[1][2]'), []);
});

test('a parameter that is not an array is reported too', () => {
	// `paramlist.xml` says which parameters are arrays, and a scalar one
	// subscripted anyway is the same leftover as a name that does not exist —
	// `pen_text[i]` in `Maßkettenschablone AOL`, in the same half-finished
	// UI_INFIELD block that supplies four of the corpus's missing names.
	assert.deepEqual(checkInPart('bShowFrame[1] = 0'), [
		'`bShowFrame` is subscripted, but `TestObject` declares it as a plain ' +
			'Boolean parameter, not an array.',
	]);
});

test('a fixed parameter is Archicad\'s, however the part declares it', () => {
	// `ac_bottomlevel` is a scalar Length in this part's list, but the keyword
	// table knows it as a fixed parameter — and the vendored list is an AC27
	// snapshot that will always trail, so those names are never ours to judge.
	assert.deepEqual(checkInPart('x = ac_bottomlevel[1]'), []);
});

// A whole array where one value is wanted. The corpus holds not one — 3860
// bare array references, every one an item of a list, an assignment's whole
// right-hand side, or the argument of a function that takes the whole array —
// so these cases are the entire proof that the check fires.

const WHOLE = /is a whole array/;
const ROW = /is a whole row/;

test('a whole array cannot be an index', () => {
	// The project owner's example.
	const msgs = check('dim arr_a[]\ndim arr_b[]\narr_a[1] = 42\nx = arr_b[arr_a]');
	assert.equal(msgs.length, 1);
	assert.equal(
		msgs[0],
		'`arr_a` is a whole array, which cannot stand as an index: write `arr_a[…]` for an ' +
			"element. A whole array is only accepted as an item of a list — a command's " +
			'arguments, `PUT`, `VALUES`, a `CALL`.',
	);
	assert.deepEqual(check('dim arr_a[]\ndim arr_b[]\nx = arr_b[arr_a[1]]'), []);
	// Even as a statement of its own, and on the left of an assignment.
	assert.match(check('dim arr_a[]\ndim arr_b[]\narr_b[arr_a]')[0], WHOLE);
	assert.match(check('dim arr_a[]\ndim arr_b[]\narr_b[arr_a] = 1')[0], WHOLE);
});

test('a row of a two-dimensional array cannot be an index either', () => {
	const msgs = check('dim m[][]\ndim a[]\nx = a[m[1]]');
	assert.equal(msgs.length, 1);
	assert.match(msgs[0], /^`m\[1\]` is a whole row of the two-dimensional array `m`/);
	assert.match(check('dim m[3][2]\ndim a[]\nx = a[m]')[0], /write `m\[…\]\[…\]`/);
	assert.deepEqual(check('dim m[][]\ndim a[]\nx = a[m[1][2]]'), []);
});

test('a whole array cannot be an operand', () => {
	assert.match(check('dim arr[]\nx = arr + 1')[0], WHOLE);
	assert.match(check('dim arr[]\nx = 1 + arr')[0], WHOLE);
	assert.match(check('dim arr[]\nx = 2 * -arr')[0], WHOLE);
	assert.match(check('dim arr[]\nx = a and arr')[0], WHOLE);
	assert.match(check('dim m[][]\nx = m[1] * 2')[0], ROW);
	// `=` is GDL's comparison too, and a comparison is an expression.
	assert.match(check('dim arr[]\nif arr = 1 then x = 0')[0], WHOLE);
	assert.match(check('dim arr[]\nx = (arr = 1)')[0], WHOLE);
	// A list item with a sign in front is an expression too.
	assert.match(check('dim arr[]\nadd -arr, 0, 0')[0], WHOLE);
});

test('a whole array cannot be a condition or a loop bound', () => {
	assert.match(check('dim arr[]\nif arr then x = 0')[0], WHOLE);
	assert.match(check('dim arr[]\nfor i = 1 to arr\nnext i')[0], WHOLE);
	assert.match(check('dim arr[]\nwhile arr do\nendwhile')[0], WHOLE);
});

test('a scalar function takes one element, not the array', () => {
	assert.match(check('dim arr[]\nx = str(arr, 1, 0)')[0], /an argument of `STR`/);
	assert.match(check('dim arr[]\nx = (arr)')[0], /a bracketed expression/);
	// …but some functions are made for the whole array.
	assert.deepEqual(check('dim arr[]\nn = vardim1(arr)'), []);
	assert.deepEqual(check('dim m[][]\nn = vardim2(m)'), []);
	assert.deepEqual(check('dim arr[]\nn = request("FONTNAMES_LIST", "", arr)'), []);
	assert.deepEqual(check('dim arr[]\nn = split(s, "%n", arr)'), []);
	assert.deepEqual(check('dim arr[]\nn = callfunction(ch, "GetPolylineVertices", id, arr)'), []);
});

test('a whole array is accepted wherever values are listed', () => {
	assert.deepEqual(check('dim arr[]\nput arr'), []);
	assert.deepEqual(check('dim arr[]\nput 1, arr, 2'), []);
	assert.deepEqual(check('dim arr[]\nvalues "p" arr, custom'), []);
	assert.deepEqual(check('dim arr[]\nvalues "p" "a" + "b" arr'), []);
	assert.deepEqual(check('dim arr[]\npoly2_b n, 7, 1, 2, arr'), []);
	assert.deepEqual(check('dim arr[]\nif a then put arr else put 0'), []);
	assert.deepEqual(check('dim arr[]\nprint arr'), []);
	assert.deepEqual(check('dim arr[]\nend arr'), []);
	// A row of a two-dimensional array, too.
	assert.deepEqual(check('dim m[][]\nput m[1]'), []);
});

test('a whole array may be assigned and handed over by name', () => {
	// LET is one of the guide's own whole-array statements.
	assert.deepEqual(check('dim arr[]\ndim b[]\nb = arr'), []);
	assert.deepEqual(check('dim arr[]\nlet b = arr'), []);
	assert.deepEqual(check('dim arr[]\nif a then b = arr'), []);
	assert.deepEqual(check('dim m[][]\ndim v[]\nm[1] = v'), []);
	assert.deepEqual(check('dim arr[]\ncall "m" parameters a = arr, b = 1'), []);
	assert.deepEqual(check('dim arr[]\ncall "m" parameters all a = arr'), []);
	assert.deepEqual(check('dim arr[]\nparameters p = arr'), []);
	assert.deepEqual(check('dim arr[]\ncall "m" parameters a = 1 returned_parameters arr'), []);
	// A material's ADDITIONAL_DATA hands colour arrays over the same way —
	// 37 times in `Billardtisch AOL` and `PV-Modul AOL`.
	assert.deepEqual(
		check('dim c[3]\ndefine material "m" 0, 1, 1, 1 additional_data x = 1, col = c'),
		[],
	);
	// …but a named argument's value is still an expression.
	assert.match(check('dim arr[]\ncall "m" parameters a = arr + 1')[0], WHOLE);
});

test('a whole array is judged only where a declaration says it is one', () => {
	// A dict member is no array, even with a `DIM` of its name about.
	assert.deepEqual(check('dim arr[]\nx = d.arr + 1'), []);
	assert.deepEqual(check('dim arr[]\nx = d[1].arr + 1'), []);
	// A name never `DIM`med is a scalar as far as we can tell.
	assert.deepEqual(check('x = arr + 1'), []);
	// A `DIM` below the use still makes it an array, source order not being
	// execution order once GOSUB is in play.
	assert.match(check('x = arr + 1\ndim arr[]')[0], WHOLE);
});

test('a whole parameter array or master array is judged too', () => {
	assert.match(checkInPart('x = aSegmentWidths + 1')[0], WHOLE);
	assert.match(checkInPart('x = a[gSegmentLengths]', '2d.gdl').at(-1)!, WHOLE);
	// A parameter's dimension count is never read from the XML, so one index
	// on a parameter is an element, never a row.
	assert.deepEqual(checkInPart('x = aSegmentWidths[1] + 1'), []);
	assert.deepEqual(checkInPart('put aSegmentWidths'), []);
});

test('a constant variable index is checked like a literal', () => {
	assert.deepEqual(checkInPart('VAR = 3\ndim myarr[2]\nmyarr[VAR] = 41'), [
		'`myarr` is declared with 2 elements, so index 3 (the value of `VAR`) is out of bounds.',
	]);
	assert.match(checkInPart('k = -1\ndim q[]\nq[k] = 1')[0], /indices start at 1/);
	// Written twice with the same number is still one value.
	assert.equal(checkInPart('n = 3\nif a then n = 3\ndim q[2]\nx = q[n]').length, 1);
	assert.deepEqual(checkInPart('n = 2\ndim q[2]\nq[n] = 1'), []);
});

test('a variable that may hold something else is not judged', () => {
	const body = '\ndim q[2]\nq[n] = 1';
	assert.deepEqual(checkInPart('n = 3\nn = 1' + body), []);
	assert.deepEqual(checkInPart('n = 3\nn = n + 1' + body), []);
	assert.deepEqual(checkInPart('n = 3\nif a then n = m' + body), []);
	assert.deepEqual(checkInPart('n = 3\nfor n = 1 to 2\nnext n' + body), []);
	assert.deepEqual(checkInPart('n = 3\nr = request ("Name_of_program", "", n)' + body), []);
	assert.deepEqual(checkInPart('n = 3\ncall "m" parameters all returned_parameters n' + body), []);
	// 0 is a counter nothing increments any more, its reads guarded.
	assert.deepEqual(checkInPart('n = 0\ndim q[]\nif n > 0 then x = q[n]'), []);
	// A later `DIM` in a subroutine may well be the one that runs first.
	assert.deepEqual(checkInPart('n = 4\ngosub "w"\ndim q[3]\nx = q[n]\nend\n"w":\ndim q[5]\nreturn'), []);
	assert.deepEqual(checkInPart('n = 4\ndim q[5]\ndim q[3]\nx = q[n]'), []);
	// A parameter's value comes from the dialog.
	assert.deepEqual(checkInPart('A = 3\ndim q[2]\nq[A] = 1'), []);
	// Outside a library part the other writers cannot be known.
	assert.deepEqual(check('n = 3' + body), []);
});

test('a constant from the master script is checked, unless this script rewrites it', () => {
	const uri = partUri('3d.gdl');
	const master = (u: string) => (u === partUri('1d.gdl') ? 'IDX = 3' : undefined);
	const run = (text: string) =>
		provideArrayDiagnostics(analyze(uri, text), TextDocument.create(uri, 'gdl-hsf', 1, text), master);
	assert.equal(run('dim q[2]\nq[IDX] = 1').length, 1);
	assert.equal(run('IDX = 1\ndim q[2]\nq[IDX] = 1').length, 0);
});
