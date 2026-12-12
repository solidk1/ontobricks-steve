/* Browser-local state. Each edit operates on a draft so a failed page never
 * commits half an expansion or discards the user's forward history. */
class BrowseModel {
    constructor(overview, state) {
        this.overview = overview;
        this.state = state || {
            domain: '', inferred: true, types: [], edges: [], revision: '',
            root: null, branches: new Map(), pins: new Map(), hidden: new Set(), missing: {}
        };
    }

    copy() {
        return new BrowseModel(this.overview, structuredClone(this.state));
    }

    async enter(domain, inferred, read) {
        const fresh = new BrowseModel(this.overview).state;
        Object.assign(fresh, {domain, inferred});
        if (domain) Object.assign(fresh, await read(fresh, 'catalog'));
        this.state = fresh;
    }

    reset() {
        this.state.branches.clear();
        this.state.pins.clear();
    }

    async focus(record, read) {
        this.reset();
        this.state.root = record;
        this.state.hidden.delete(record.type);
        await this.expand(record, read);
    }

    // Count the entire retained exploration, including hidden contributions.
    checkSize() {
        if (this.project(true).nodes.size > 250) {
            throw new Error('This would exceed 250 nodes. Collapse a branch first.');
        }
    }

    async expand(node, read, all = false) {
        const {branches, hidden} = this.state;
        let groups;
        if (node.kind === 'summary') {
            groups = branches.get(node.source).filter(g => g.type === node.type);
        } else {
            if (!branches.has(node.id)) {
                const result = await read(this.state, 'hop', {source: node.id});
                branches.set(node.id, result.groups);
                this.checkSize();
                if (!all) return;
            }
            groups = branches.get(node.id);
        }
        let changed = false;
        for (const group of groups) {
            if (!all && hidden.has(group.type)) continue;
            while (group.items.length < group.count) {
                if (all && group.count > 250) throw new Error('This group exceeds 250 nodes. Open a page instead.');
                const page = await read(this.state, 'members', {
                    source: node.source || node.id, type: group.type, after: group.items.at(-1)?.id || ''
                });
                if (!page.items.length || page.items.length + group.items.length > group.count) {
                    throw new Error('The group changed. Reopen the domain for fresh counts.');
                }
                group.items.push(...page.items);
                changed = true;
                this.checkSize();
                if (!all) break;
            }
        }
        if (!changed && !all) throw new Error('Show hidden types to see the remaining neighbours.');
    }

    collapse(node) {
        const {branches} = this.state;
        if (node.kind === 'summary') {
            branches.get(node.source).find(g => g.type === node.type).items = [];
        } else {
            branches.delete(node.id);
        }
        this.prune();
    }

    // Walk only open contributions from the root. A detached cycle must not
    // keep itself open. Detached pins survive as records, without descendants.
    prune() {
        const {branches, root} = this.state;
        const reached = new Set([root.id]);
        for (const id of reached) {
            for (const group of branches.get(id) || []) {
                for (const member of group.items) reached.add(member.id);
            }
        }
        for (const id of branches.keys()) if (!reached.has(id)) branches.delete(id);
    }

    togglePin(node) {
        const {pins} = this.state;
        if (pins.has(node.id)) {
            pins.delete(node.id);
            this.prune();
        } else {
            pins.set(node.id, node);
        }
    }

    async badges(read) {
        if (!this.state.root) return;
        const visible = [...this.project().nodes.values()].filter(n => n.kind === 'instance').map(n => n.id);
        this.state.missing = visible.length ? (await read(this.state, 'missing', {visible})).missing : {};
    }

    project(includeHidden = false) {
        const {domain, types, root, pins, branches, hidden, missing} = this.state;
        const nodes = new Map(), edges = new Map();
        const connect = (from, to, edge, grouped = false) => {
            const owner = from;
            if (edge.direction === 'in') [from, to] = [to, from];
            const id = JSON.stringify([from, to, edge.predicate || edge.label]);
            if (!edges.has(id)) edges.set(id, {id, from, to, label: edge.label, groupedAt: []});
            // A group already carries this relationship label for its owner.
            // Selecting a member should still show the individual edge label.
            if (grouped) edges.get(id).groupedAt.push(owner);
        };
        if (!root) {
            for (const item of domain ? types : this.overview.domains) {
                if (!hidden.has(item.id)) nodes.set(item.id, {...item, kind: domain ? 'type' : 'domain'});
            }
            for (const edge of domain ? this.state.edges : this.overview.edges) connect(edge.from, edge.to, edge);
        } else {
            const names = new Map(types.map(t => [t.id, t.label]));
            const add = item => {
                if ((!includeHidden && hidden.has(item.type)) || nodes.has(item.id)) return;
                nodes.set(item.id, {
                    ...item, kind: 'instance', caption: names.get(item.type), missing: missing[item.id] || 0,
                    pinned: pins.has(item.id), expanded: branches.has(item.id)
                });
            };
            add(root);
            for (const pin of pins.values()) add(pin);
            for (const [source, groups] of branches) {
                for (const group of groups) {
                    if (!includeHidden && hidden.has(group.type)) continue;
                    if (group.edges.length) {
                        const id = JSON.stringify(['group', source, group.type]);
                        nodes.set(id, {id, source, type: group.type, kind: 'summary', label: names.get(group.type),
                            count: group.count, loaded: group.items.length, expanded: group.items.length > 0});
                        for (const edge of group.edges) connect(source, id, edge);
                    }
                    for (const item of group.items) {
                        add(item);
                        for (const edge of item.edges) connect(source, item.id, edge, group.edges.length > 0);
                    }
                }
            }
        }
        return {nodes, edges: [...edges.values()].filter(e => nodes.has(e.from) && nodes.has(e.to))};
    }
}

class BrowseHistory {
    constructor() {
        this.entries = [];
        this.index = -1;
    }

    push(view) {
        this.entries.splice(this.index + 1);
        this.entries.push(view);
        if (this.entries.length > 50) this.entries.shift();
        this.index = this.entries.length - 1;
    }

    move(delta, current) {
        if (!this.entries[this.index + delta]) return null;
        this.entries[this.index] = current;
        this.index += delta;
        return this.entries[this.index];
    }
}

if (typeof module !== 'undefined') module.exports = {BrowseModel, BrowseHistory};
