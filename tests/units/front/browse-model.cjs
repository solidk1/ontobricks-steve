const assert = require('node:assert/strict');
const {BrowseModel, BrowseHistory} = require('../../../src/front/static/query/js/browse-model.js');
const BrowseCanvas = require('../../../src/front/static/query/js/browse-canvas.js');
const BrowseTypeKey = require('../../../src/front/static/query/js/browse-type-key.js');

// No name-based fallback, including for types in the original demo.
const types = [
    {id: 'urn:Subject', label: 'Subject'},
    {id: 'urn:TreatmentArm', name: 'TreatmentArm'},
    {id: 'urn:Cargo', name: 'Cargo', emoji: '🚢', color: '#1a2b3c'},
    {id: 'urn:CargoShip', label: 'Shipping Route', emoji: '📦'},
    {id: 'urn:Depot', label: 'Shipping Region', emoji: '📦'},
    {id: 'urn:Technician', name: 'Technician', emoji: '👩‍🔧'},
    {id: 'urn:City', label: '東京', emoji: '<img onerror=alert(1)>'},
    ...Array.from({length: 45}, (_, i) => ({id: 'urn:Fan' + i, label: 'Fan'}))
];
const key = new BrowseTypeKey(types);
assert.deepEqual(key.styles, new BrowseTypeKey([...types].reverse()).styles);
assert.equal(new Set([...key.styles.values()].map(s => s.icon || s.initials)).size, types.length);
assert.equal(key.styles.get('urn:Subject').initials, 'SU');
assert.equal(key.styles.get('urn:TreatmentArm').initials, 'TA');
assert.deepEqual(key.styles.get('urn:Cargo'), {icon: '🚢', color: '#1a2b3c'});
assert.equal(key.styles.get('urn:Technician').icon, '👩‍🔧');
assert.equal(key.styles.get('urn:City').initials, '東京');
assert.equal(key.styles.get('urn:CargoShip').initials, 'SR');
assert.equal(key.styles.get('urn:Depot').icon, '');

const canvas = Object.assign(Object.create(BrowseCanvas.prototype), {graph: {order: 30}, query: 'subject'});
const arm = {kind: 'instance', size: 12, label: 'Arm B', color: 'test-color', search: 'arm b'};
const muted = canvas.reduceNode('b', arm);
assert.equal(muted.label, arm.label);
assert.equal(muted.color, arm.color);
assert(muted.muted);
assert(canvas.reduceNode('a', {...arm, search: 'subject'}).forceLabel);
canvas.selected = 'b';
assert(canvas.reduceNode('b', arm).forceLabel);
assert(!canvas.reduceNode('b', arm).muted);

// Both directions of the selected record stay legible. A remote record and
// its DOM overlay must fade together without losing their original styles.
const flags = new Set();
const focus = Object.assign(Object.create(BrowseCanvas.prototype), {
    graph: {
        order: 4,
        getNodeAttribute: (id, key) => key === 'kind' ? (id === 'count' ? 'summary' : 'instance') : id,
        neighbors: () => ['parent', 'child'],
        hasExtremity: (edge, node) => edge.split('-').includes(node)
    },
    colors: {primary: 'accent', dimNode: 'grey', dimEdge: 'pale'},
    markers: new Map([['remote', {classList: {toggle: (cls, on) => on ? flags.add(cls) : flags.delete(cls)}}]]),
    renderer: {
        edgeLabelWeight: 'normal',
        getSetting(key) { return this[key]; },
        setSetting(key, value) { this[key] = value; },
        refresh() {}
    }
});
const record = {...arm, search: 'remote'};
const relation = {label: 'has', groupedAt: [], color: 'default'};
focus.highlight('root', '');
assert.equal(focus.renderer.edgeLabelWeight, 'bold');
for (const id of ['root', 'parent', 'child']) assert.equal(focus.reduceNode(id, record).color, record.color);
assert.equal(focus.reduceNode('remote', record).color, 'grey');
assert.equal(focus.reduceNode('remote', record).label, '');
assert(flags.has('is-dimmed'));
for (const edgeId of ['parent-root', 'root-child']) {
    assert.equal(focus.reduceEdge(edgeId, relation).color, 'accent');
    assert.equal(focus.reduceEdge(edgeId, relation).label, 'has');
}
assert.equal(focus.reduceEdge('remote-child', relation).color, 'pale');
assert.equal(focus.reduceEdge('remote-child', {...relation, bridge: true}).label, '');
focus.highlight('root', 'Remote');
assert.equal(focus.renderer.edgeLabelWeight, 'bold');
assert(!flags.has('is-dimmed') && flags.has('is-match'));
assert.equal(focus.reduceNode('remote', record).label, record.label);
for (const id of ['count', null]) {
    focus.highlight(id, '');
    assert.equal(focus.renderer.edgeLabelWeight, id ? 'bold' : 'normal');
    assert.equal(flags.size, 0);
    assert.equal(focus.reduceNode('remote', record).color, record.color);
    assert.equal(focus.reduceEdge('remote-child', relation).color, relation.color);
}

const edge = {direction: 'out', label: 'links'};
const item = (id, type = 'Site') => ({id, type, label: id, edges: [edge]});
const small = (...ids) => ({type: 'Site', count: ids.length, edges: [], items: ids.map(id => item(id))});
const large = count => ({type: 'Patient', count, edges: [edge], items: []});
const links = {
    A: [small('B', 'C')], B: [small('D', 'E')], C: [small('D')],
    E: [small('F')], F: [small('E')], D: [large(65)], G: [large(300)]
};
const calls = [];
async function read(_, action, args) {
    calls.push([action, args.source]);
    if (action === 'hop') return {groups: structuredClone(links[args.source])};
    if (action === 'members') {
        const offset = Number(args.after || 0);
        return {items: Array.from({length: Math.min(25, 65 - offset)}, (_, i) => item(String(offset + i + 1), 'Patient'))};
    }
    if (action === 'missing') return {missing: {D: 65 - args.visible.filter(id => /^\d+$/.test(id)).length}};
    throw Error('Unexpected read');
}
(async () => {
    const model = new BrowseModel({domains: [], edges: []});
    const nodes = () => model.project().nodes;
    await model.focus(item('A'), read);
    assert.deepEqual([...nodes().keys()], ['A', 'B', 'C']);
    assert.deepEqual(calls, [['hop', 'A']]);
    for (const id of ['B', 'C', 'E', 'F', 'D']) await model.expand(nodes().get(id), read);
    model.togglePin(nodes().get('E'));
    model.collapse(nodes().get('B'));
    assert(nodes().has('D') && nodes().has('E') && !nodes().has('F'));
    assert(!nodes().get('E').expanded && nodes().get('D').expanded);
    model.togglePin(nodes().get('E'));
    assert(!nodes().has('E'));
    const summary = [...nodes().values()].find(n => n.kind === 'summary');
    assert.equal(summary.count, 65);
    assert.equal(summary.loaded, 0);
    assert.equal(calls.filter(([a]) => a === 'members').length, 0);
    await model.expand(nodes().get('D'), read);
    await model.badges(read);
    assert.equal(nodes().get('D').missing, 40);
    assert.equal(nodes().get(summary.id).loaded, 25);
    const {edges} = model.project();
    assert.deepEqual(edges.find(e => e.to === summary.id).groupedAt, []);
    assert.deepEqual(edges.find(e => e.to === '1').groupedAt, ['D']);
    const pageOne = model.copy();
    await model.expand(summary, read, true);
    await model.badges(read);
    assert.equal(nodes().get('D').missing, 0);
    assert.equal(nodes().get(summary.id).loaded, 65);
    assert.equal(pageOne.project().nodes.get(summary.id).loaded, 25);
    model.state.hidden.add('Patient');
    await model.badges(read);
    assert.equal(nodes().get('D').missing, 65);
    assert(!nodes().has(summary.id));
    model.state.hidden.clear();
    assert.equal(nodes().get(summary.id).loaded, 65);
    model.collapse(summary);
    assert.equal(nodes().get(summary.id).loaded, 0);
    const draft = model.copy();
    await draft.focus(item('G'), read);
    await assert.rejects(draft.expand(item('G'), read, true), /250 nodes/);
    assert.equal(model.state.root.id, 'A');
    const history = new BrowseHistory();
    history.push({model: pageOne});
    history.push({model});
    assert.equal(history.move(-1, {model}).model.project().nodes.get(summary.id).loaded, 25);
    history.push({model: draft});
    assert.equal(history.move(1, {}), null);
    for (let i = 0; i < 55; i++) history.push({i});
    assert.equal(history.entries.length, 50);
})().catch(error => { console.error(error); process.exitCode = 1; });
