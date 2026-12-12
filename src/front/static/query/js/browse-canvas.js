/* Sigma owns rendering and camera transforms. D3 only moves the visible nodes. */
class BrowseCanvas {
    constructor(host, actions) {
        this.host = host;
        this.actions = actions;
        this.positions = new Map();
        this.badges = new Map();
        this.auto = true;
        this.graph = new graphology.Graph({multi: true, type: 'directed'});
        const style = getComputedStyle(host);
        const token = key => style.getPropertyValue('--db-' + key).trim();
        this.colors = {
            ink: token('text'), muted: token('text-secondary'), faint: token('border'),
            primary: token('primary'), canvas: token('canvas-warm'), surface: token('surface-warm'),
            accent: token('primary-selected-text') || token('primary-dark'), tint: token('primary-light')
        };
        this.renderer = new Sigma(this.graph, host, {
            allowInvalidContainer: true, labelFont: style.fontFamily, labelSize: 12,
            renderEdgeLabels: true, defaultEdgeType: 'arrow', edgeLabelSize: 11,
            edgeLabelColor: {color: this.colors.muted}, labelRenderedSizeThreshold: 3,
            labelDensity: 1, labelGridCellSize: 85, zIndex: true,
            defaultDrawNodeLabel: this.drawLabel.bind(this), defaultDrawNodeHover: this.drawLabel.bind(this),
            minCameraRatio: .12, maxCameraRatio: 4, stagePadding: 85,
            nodeReducer: (id, attributes) => this.reduceNode(id, attributes),
            edgeReducer: (id, a) => {
                const active = this.graph.hasExtremity(id, this.selected);
                return {...a, size: active ? 1.8 : 1, color: active ? this.colors.primary : a.color,
                    label: active || a.bridge ? a.label : '', forceLabel: active || a.bridge};
            }
        });
        this.renderer.on('afterRender', () => this.positionBadges());
        this.bindPointer();
        this.simulation = d3.forceSimulation().stop().velocityDecay(.43).alphaDecay(.04)
            .force('charge', d3.forceManyBody().strength(n => n.kind === 'instance' ? -190 : -360))
            .force('collision', d3.forceCollide(n => n.kind === 'instance' ? 54 : 75).iterations(2))
            .force('centre', d3.forceCenter(0, 0))
            .on('tick', () => this.graph.updateEachNodeAttributes((id, a) => {
                const p = this.positions.get(id);
                return {...a, x: p.x, y: p.y};
            }, {attributes: ['x', 'y']}));
    }

    reduceNode(id, a) {
        const active = id === this.selected;
        const match = !this.query || a.search.includes(this.query);
        return {...a, color: match ? a.color : this.colors.faint, label: match ? a.label : '',
            size: a.size + (active ? 2 : 0), highlighted: active, zIndex: active ? 3 : 1,
            forceLabel: match && (a.kind !== 'instance' || active || this.graph.order < 17)};
    }

    drawLabel(ctx, data, settings) {
        if (!data.label) return;
        const c = this.colors, x = data.x, y = data.y + data.size + 16;
        ctx.save();
        ctx.textAlign = 'center';
        const text = (value, baseline, font, color) => {
            ctx.font = font + ' ' + settings.labelFont;
            const short = value.length > 32 ? value.slice(0, 30) + '…' : value;
            const width = ctx.measureText(short).width;
            ctx.fillStyle = c.canvas;
            ctx.fillRect(x - width / 2 - 3, baseline - 13, width + 6, 17);
            ctx.fillStyle = color;
            ctx.fillText(short, x, baseline);
        };
        text(data.label, y, data.kind === 'domain' ? '650 15px' : '600 12px', c.ink);
        if (data.caption) text(data.caption, y + 16, '11px', c.muted);
        if (data.countText) {
            ctx.font = '650 11px ' + settings.labelFont;
            const w = ctx.measureText(data.countText).width + 20;
            ctx.beginPath();
            ctx.roundRect(x - w / 2, y + 7, w, 21, 11);
            ctx.fillStyle = c.surface;
            ctx.fill();
            ctx.fillStyle = c.tint;
            ctx.fill();
            ctx.fillStyle = c.accent;
            ctx.fillText(data.countText, x, y + 21);
            if (data.progress) text(data.progress, y + 44, '11px', c.muted);
        }
        ctx.restore();
    }

    updateBadge(node) {
        if (!node.missing) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'browse-badge';
        button.title = node.label + ' · ' + node.missing + ' related ' +
            (node.missing === 1 ? 'entity' : 'entities') + ' not shown. Click to expand.';
        button.setAttribute('aria-label', button.title);
        button.onclick = event => {
            event.stopPropagation();
            this.actions.expand(node);
        };
        this.badges.set(node.id, button);
        this.host.append(button);
    }

    positionBadges() {
        for (const [id, button] of this.badges) {
            const data = this.renderer.getNodeDisplayData(id);
            if (!data) continue;
            const p = this.renderer.graphToViewport(this.graph.getNodeAttributes(id));
            const radius = this.renderer.scaleSize(data.size);
            button.style.fontSize = radius + 'px';
            button.style.transform = 'translate(' + (p.x + radius * .33) + 'px,' + (p.y - radius * 1.57) + 'px)';
        }
    }

    render(view, selected, query, saved) {
        this.simulation.stop();
        this.dragged = null;
        this.selected = selected;
        this.query = query;
        if (saved) {
            this.positions = new Map(saved.positions);
            this.auto = saved.auto;
        }
        for (const badge of this.badges.values()) badge.remove();
        this.badges.clear();
        this.graph.clear();
        const points = [];
        const palette = ['#7256ad', '#177e86', '#af5c2f', '#466dbe', '#a74773', '#40734a'];
        const neighbors = new Map();
        for (const e of view.edges) {
            if (!neighbors.has(e.to)) neighbors.set(e.to, e.from);
            if (!neighbors.has(e.from)) neighbors.set(e.from, e.to);
        }
        for (const n of view.nodes.values()) {
            const anchor = this.positions.get(neighbors.get(n.id));
            const p = this.positions.get(n.id) || {id: n.id,
                x: (anchor?.x || 0) + (Math.random() - .5) * 170,
                y: (anchor?.y || 0) + (Math.random() - .5) * 170};
            Object.assign(p, {kind: n.kind, fx: n.pinned ? p.x : null, fy: n.pinned ? p.y : null});
            points.push(p);
            this.positions.set(n.id, p);
            const colorIndex = [...(n.type || n.id)].reduce((a, b) => a + b.charCodeAt(0), 0) % palette.length;
            const progress = n.loaded ? n.loaded + ' shown · ' + (n.count - n.loaded) + ' remaining' : 'Collapsed group';
            this.graph.addNode(n.id, {
                x: p.x, y: p.y, label: n.label, kind: n.kind,
                size: {domain: 26, type: 17, summary: 19, instance: 12}[n.kind],
                color: n.kind === 'domain' ? this.colors.primary : palette[colorIndex],
                caption: n.caption, countText: n.count?.toLocaleString(),
                progress: n.kind === 'summary' ? progress : '',
                search: [n.label, n.caption, n.name, n.key].join(' ').toLowerCase()
            });
            this.updateBadge(n);
        }
        for (const e of view.edges) {
            this.graph.addEdgeWithKey(e.id, e.from, e.to, {
                label: e.label, color: '#c6bfd5', bridge: view.nodes.get(e.from).kind === 'domain'
            });
        }
        const links = view.edges.map(e => ({source: e.from, target: e.to}));
        this.simulation.force('links', null).nodes(points)
            .force('links', d3.forceLink(links).id(p => p.id).distance(163).strength(.18));
        this.renderer.setCustomBBox(null);
        if (saved) this.renderer.getCamera().setState(saved.camera);
        else if (this.auto) this.reflow();
        this.renderer.refresh();
    }

    reflow() {
        this.simulation.alpha(.7).restart();
    }

    fit() {
        this.renderer.setCustomBBox(null);
        this.renderer.getCamera().setState({x: .5, y: .5, ratio: 1.04, angle: 0});
    }

    snapshot() {
        return {
            positions: [...this.positions].map(([id, p]) => [id, {id, x: p.x, y: p.y}]),
            camera: this.renderer.getCamera().getState(), auto: this.auto
        };
    }

    bindPointer() {
        const r = this.renderer;
        this.host.addEventListener('contextmenu', e => e.preventDefault());
        r.on('clickNode', e => { if (!this.moved) this.actions.select(e.node); });
        r.on('clickStage', () => { if (!this.moved) this.actions.select(null); });
        r.on('doubleClickNode', e => {
            e.event.preventSigmaDefault();
            this.actions.activate(e.node);
        });
        r.on('rightClickNode', e => {
            e.event.preventSigmaDefault();
            this.actions.menu(e.node, e.event);
        });
        r.on('downNode', e => {
            if (e.event.original?.button) return;
            this.dragged = this.positions.get(e.node);
            if (!r.getCustomBBox()) r.setCustomBBox(r.getBBox());
        });
        r.getMouseCaptor().on('mousemovebody', e => {
            if (!this.dragged) return;
            const p = this.dragged, xy = r.viewportToGraph(e);
            Object.assign(p, xy, {fx: xy.x, fy: xy.y});
            this.graph.mergeNodeAttributes(p.id, xy);
            this.moved = true;
            if (this.auto) this.simulation.alpha(.25).restart();
            e.preventSigmaDefault();
            e.original.preventDefault();
            e.original.stopPropagation();
        });
        r.getMouseCaptor().on('mouseup', () => {
            if (!this.dragged) return;
            const p = this.dragged;
            if (!this.actions.pinned(p.id)) p.fx = p.fy = null;
            this.dragged = null;
            setTimeout(() => { this.moved = false; }, 120);
            r.setCustomBBox(null);
            if (this.auto) this.simulation.alpha(.3).restart();
        });
    }
}
