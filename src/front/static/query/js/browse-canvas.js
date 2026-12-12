/* Sigma owns rendering and camera transforms. D3 only moves the visible nodes. */
class BrowseCanvas {
    constructor(host, actions) {
        this.host = host;
        this.actions = actions;
        this.positions = new Map();
        this.markers = new Map();
        this.auto = true;
        this.graph = new graphology.Graph({multi: true, type: 'directed'});
        const style = getComputedStyle(host);
        const token = key => style.getPropertyValue('--db-' + key).trim();
        const grey = d3.interpolateRgb(token('surface-warm'), token('text-secondary'));
        this.colors = {
            ink: token('text'), muted: token('text-secondary'),
            primary: token('primary'), canvas: token('canvas-warm'), surface: token('surface-warm'),
            edge: d3.interpolateRgb(token('canvas-warm'), token('text-secondary'))(.38),
            dimNode: grey(.2), dimEdge: grey(.12),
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
            edgeReducer: (id, attributes) => this.reduceEdge(id, attributes)
        });
        this.renderer.on('afterRender', () => this.positionMarkers());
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

    isDimmed(id, hit) {
        return !!this.neighborhood && !this.neighborhood.has(id) && !hit;
    }

    reduceNode(id, a) {
        const active = id === this.selected;
        const hit = !!this.query && a.search.includes(this.query);
        if (this.isDimmed(id, hit)) {
            return {...a, color: this.colors.dimNode, label: '', forceLabel: false, zIndex: 0};
        }
        return {...a, muted: !!this.query && !hit && !active,
            size: a.size + (active ? 2 : 0), highlighted: active, zIndex: active ? 3 : hit ? 2 : 1,
            forceLabel: a.kind !== 'instance' || active || hit || this.graph.order < 17};
    }

    reduceEdge(id, a) {
        const active = this.selected && this.graph.hasExtremity(id, this.selected);
        if (this.neighborhood && !active) {
            return {...a, color: this.colors.dimEdge, label: '', forceLabel: false, size: 1};
        }
        const showLabel = a.bridge || (active && !a.groupedAt.includes(this.selected));
        return {...a, size: active ? 1.8 : 1, color: active ? this.colors.primary : a.color,
            label: showLabel ? a.label : '', forceLabel: !!showLabel};
    }

    highlight(selected, query) {
        this.selected = selected;
        this.query = query.trim().toLowerCase();
        // A count is a paging control. Its members link to the parent, not the count.
        this.neighborhood = selected && this.graph.getNodeAttribute(selected, 'kind') !== 'summary'
            ? new Set([selected, ...this.graph.neighbors(selected)]) : null;
        for (const [id, marker] of this.markers) {
            const search = this.graph.getNodeAttribute(id, 'search');
            const hit = !!this.query && search.includes(this.query);
            marker.classList.toggle('is-selected', id === selected);
            marker.classList.toggle('is-match', hit);
            marker.classList.toggle('is-dimmed', this.isDimmed(id, hit));
        }
        // Only highlighted edges have labels during selection. Sigma redraws on a setting change.
        const weight = selected ? 'bold' : 'normal';
        if (this.renderer.getSetting('edgeLabelWeight') !== weight) {
            this.renderer.setSetting('edgeLabelWeight', weight);
        } else {
            this.renderer.refresh();
        }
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
        text(data.label, y, data.kind === 'domain' ? '650 15px' : '600 12px', data.muted ? c.muted : c.ink);
        if (data.caption) text(data.caption, y + 16, '11px', c.muted);
        if (data.progress) text(data.progress, y + 16, '11px', c.muted);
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
        }
        ctx.restore();
    }

    addMarker(node, symbol) {
        const marker = document.createElement('div');
        marker.className = 'browse-marker';
        marker.append(symbol);
        this.markers.set(node.id, marker);
        this.host.append(marker);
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
        marker.append(button);
    }

    positionMarkers() {
        for (const [id, marker] of this.markers) {
            const data = this.renderer.getNodeDisplayData(id);
            if (!data) continue;
            const p = this.renderer.graphToViewport(this.graph.getNodeAttributes(id));
            const radius = this.renderer.scaleSize(data.size);
            marker.style.fontSize = radius + 'px';
            marker.style.transform = 'translate(' + (p.x - radius) + 'px,' + (p.y - radius) + 'px)';
        }
    }

    render(view, typeKey, saved) {
        this.simulation.stop();
        this.dragged = null;
        if (saved) {
            this.positions = new Map(saved.positions);
            this.auto = saved.auto;
        }
        for (const marker of this.markers.values()) marker.remove();
        this.markers.clear();
        this.graph.clear();
        const points = [];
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
            const type = n.type || n.id, group = n.kind === 'summary';
            const style = typeKey.styles.get(type);
            if (style) this.addMarker(n, typeKey.symbol(type, group ? n.count : undefined));
            this.graph.addNode(n.id, {
                x: p.x, y: p.y, label: n.label, kind: n.kind,
                size: {domain: 26, type: 17, summary: 19, instance: 12}[n.kind],
                color: style?.color || this.colors.primary,
                caption: n.caption, countText: group ? '' : n.count?.toLocaleString(),
                progress: group ? n.loaded + ' of ' + n.count.toLocaleString() + ' shown' : '',
                search: [n.label, n.caption, n.name, n.key].join(' ').toLowerCase()
            });
        }
        for (const e of view.edges) {
            this.graph.addEdgeWithKey(e.id, e.from, e.to, {
                label: e.label, groupedAt: e.groupedAt, color: this.colors.edge, bridge: view.nodes.get(e.from).kind === 'domain'
            });
        }
        const links = view.edges.map(e => ({source: e.from, target: e.to}));
        this.simulation.force('links', null).nodes(points)
            .force('links', d3.forceLink(links).id(p => p.id).distance(163).strength(.18));
        this.renderer.setCustomBBox(null);
        if (saved) this.renderer.getCamera().setState(saved.camera);
        else if (this.auto) this.reflow();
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

if (typeof module !== 'undefined') module.exports = BrowseCanvas;
