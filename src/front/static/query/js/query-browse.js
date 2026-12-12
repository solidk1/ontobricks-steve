/* Knowledge Graph > Browse. The existing Explorer keeps its own graph. */
window.GraphBrowse = (() => {
    'use strict';
    const $ = id => document.getElementById('browse-' + id);
    const history = new BrowseHistory();
    let model, canvas, view, selected, picker, searchTimer, pending, loading;
    let detailRequest, pickerRequest;
    const closeMenu = () => { $('menu').hidden = true; };
    const closeDetail = () => { detailRequest?.abort(); $('detail').hidden = true; };
    const closePicker = () => {
        clearTimeout(searchTimer);
        pickerRequest?.abort();
        picker = null;
        $('picker').hidden = true;
    };
    function report(error) {
        if (error.name !== 'AbortError') showNotification(error.message || 'Could not open this view.', 'error');
    }

    async function request(path, options) {
        const response = await fetch('/dtwin/browse' + path, {cache: 'no-store', ...options});
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new Error(data?.message || 'Could not read the graph. Retry this action.');
        return data;
    }

    function reader(signal) {
        return ({domain, inferred, revision}, action, args = {}) => request('', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, signal,
            body: JSON.stringify({domain, inferred, revision, action, ...args})
        });
    }

    function capture() {
        return {model, selected, camera: canvas.snapshot(), picker: structuredClone(picker),
            query: $('search').value, details: !$('detail').hidden, filters: !$('filters').hidden};
    }

    function cancel() {
        pending?.abort();
        pending = null;
        $('loading').hidden = true;
    }

    async function edit(change, options = {}) {
        cancel();
        closeMenu();
        const op = pending = new AbortController();
        const read = reader(op.signal), draft = model.copy();
        $('loading').hidden = false;
        try {
            await change(draft, read);
            if (op.signal.aborted) return;
            await draft.badges(read);
            if (op.signal.aborted) return;
            history.entries[history.index] = capture();
            model = draft;
            if (options.fresh) {
                canvas.positions.clear();
                canvas.fit();
                $('search').value = '';
                closePicker();
                closeDetail();
                $('filters').hidden = true;
                selected = model.state.root?.id || null;
            } else if (options.select) selected = options.select;
            history.push(null);
            draw(null, options.details || !$('detail').hidden);
            history.entries[history.index] = capture();
        } catch (error) {
            report(error);
        } finally {
            if (op === pending) {
                cancel();
                $('domain').value = model.state.domain;
                $('inferred').checked = model.state.inferred;
            }
        }
    }

    function move(delta) {
        cancel();
        const entry = history.move(delta, capture());
        if (!entry) return;
        closeMenu();
        closePicker();
        closeDetail();
        model = entry.model;
        selected = entry.selected;
        $('search').value = entry.query;
        $('filters').hidden = !entry.filters;
        draw(structuredClone(entry.camera), entry.details);
        if (entry.picker) openPicker(entry.picker.type, structuredClone(entry.picker));
    }

    function enter(domain, inferred = model.state.inferred) {
        edit((draft, read) => draft.enter(domain, inferred, read), {fresh: true});
    }

    function focus(record) {
        edit((draft, read) => draft.focus(record, read), {fresh: true, details: true});
    }

    function expand(node, all = false) {
        edit((draft, read) => draft.expand(node, read, all), {select: node.id, details: node.kind === 'instance'});
    }

    function activate(id) {
        const node = view.nodes.get(id);
        if (!node) return;
        closeMenu();
        if (node.kind === 'domain') enter(id);
        else if (node.kind === 'type') openPicker(id);
        else if (node.kind === 'summary' ? node.loaded < node.count : node.missing) expand(node);
        else if (node.kind === 'instance') details(node);
    }

    function draw(saved, showDetails) {
        const {domain, root, inferred, types} = model.state;
        view = model.project();
        if (!view.nodes.has(selected)) selected = null;
        const entry = model.overview.domains.find(d => d.id === domain);
        const name = entry?.label;
        setKgIndicatorScope($('section').querySelector('[data-kg-status]'),
            domain !== model.overview.current && entry?.graph_backend, types.some(type => type.count > 0));
        $('domain').value = domain;
        $('inferred').checked = inferred;
        $('types').hidden = !root;
        $('filter').hidden = !domain;
        $('back').disabled = history.index <= 0;
        $('forward').disabled = history.index >= history.entries.length - 1;
        $('total').textContent = view.nodes.size + ' nodes · ' + view.edges.length + ' relationships';
        $('count-key').hidden = !domain || !!root;
        $('plus-key').hidden = !root;
        $('hint').textContent = root ? name + ' / ' + root.label + ' · Use + for one hop. Right-click for more actions.'
            : domain ? name + ' · Choose an entity type to browse its records.'
                : 'Choose a business domain to explore its entity types.';
        $('search').placeholder = root ? 'Find a visible entity…' : domain ? 'Find an entity type…' : 'Find a domain…';
        $('search').setAttribute('aria-label', $('search').placeholder);
        $('empty').hidden = !!view.nodes.size;
        $('empty').textContent = types.length ? 'All types are hidden. Use Show entity types to restore them.'
            : 'No entity types are available in this domain.';
        const reset = root ? 'Collapse all' : 'Reset view';
        $('reset').lastChild.textContent = ' ' + reset;
        $('reset').title = reset;
        $('reset').setAttribute('aria-label', reset);
        const typeKey = new BrowseTypeKey(types);
        canvas.render(view, typeKey, saved);
        $('auto').checked = canvas.auto;
        updateSelection();
        renderTypeKey(typeKey);
        const node = view.nodes.get(selected);
        if (showDetails && node?.kind === 'instance') details(node);
        else closeDetail();
        // Redrawing replaces the clicked + button or picker row.
        if (node && document.activeElement === document.body && $('section').classList.contains('active')) {
            $('graph').focus({preventScroll: true});
        }
    }

    function select(id, withDetails = true) {
        cancel();
        closePicker();
        closeMenu();
        closeDetail();
        $('filters').hidden = true;
        selected = id;
        updateSelection();
        const node = view.nodes.get(id);
        if (withDetails && node?.kind === 'instance') details(node);
    }

    function updateSelection() {
        const n = view.nodes.get(selected);
        canvas.highlight(selected, $('search').value);
        $('selection').hidden = !n;
        if (!n) return;
        const instance = n.kind === 'instance', group = n.kind === 'summary';
        $('selected').textContent = n.label;
        $('kind').textContent = n.caption || (group ? n.loaded + ' of ' + n.count + ' loaded'
            : n.kind === 'type' ? 'Entity type' : 'Business domain');
        $('details').hidden = $('pin').hidden = !instance;
        const pin = n.pinned ? 'Unpin' : 'Pin';
        $('pin').lastChild.textContent = ' ' + pin;
        $('pin').title = pin;
        $('pin').setAttribute('aria-label', pin);
        $('collapse').hidden = !n.expanded;
        $('more').hidden = !instance && !group;
        $('open').textContent = instance ? (n.expanded ? 'Load more' : 'Expand one hop')
            : group ? 'Load next ' + Math.min(25, n.count - n.loaded)
                : n.kind === 'domain' ? 'Enter domain' : 'Choose instance';
        $('open').disabled = instance ? !n.missing : group && n.loaded >= n.count;
        if ($('open').disabled) $('open').textContent = 'All shown';
    }

    function row(text, click, note = '') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'browse-row';
        button.textContent = text;
        if (note) {
            const small = document.createElement('small');
            small.textContent = note;
            button.append(small);
        }
        button.onclick = click;
        return button;
    }

    function menu(id, event) {
        select(id, false);
        const node = view.nodes.get(id), panel = $('menu');
        const instance = node.kind === 'instance';
        panel.replaceChildren();
        function action(label, handler, disabled = false) {
            const item = row(label, () => { closeMenu(); handler(); });
            item.setAttribute('role', 'menuitem');
            item.disabled = disabled;
            panel.append(item);
        }
        if (instance || node.kind === 'summary') {
            action('Expand all', () => expand(node, true), instance ? !node.missing : node.loaded === node.count);
            action('Collapse', () => edit(d => d.collapse(node)), !node.expanded);
            if (instance) {
                action('Focus', () => focus(node));
                action('View attributes', () => details(node));
            }
        } else action($('open').textContent, () => activate(id));
        panel.hidden = false;
        const bounds = $('graph').getBoundingClientRect();
        const x = event?.x ?? bounds.width, y = event?.y ?? bounds.height;
        panel.style.left = Math.max(4, Math.min(x, bounds.width - panel.offsetWidth - 6)) + 'px';
        panel.style.top = Math.max(4, Math.min(y, bounds.height - panel.offsetHeight - 6)) + 'px';
        panel.querySelector('button:enabled')?.focus();
    }

    async function details(node) {
        closeDetail();
        $('filters').hidden = true;
        $('detail').hidden = false;
        $('detail-name').textContent = node.label;
        $('related').textContent = node.missing ? node.missing + ' related entities not shown'
            : node.expanded && !model.state.branches.get(node.id)?.length ? 'No relationships' : 'All related entities shown';
        const host = $('fields');
        const field = (name, value) => {
            const dt = document.createElement('dt'), dd = document.createElement('dd');
            dt.textContent = name;
            dd.textContent = value;
            host.append(dt, dd);
        };
        host.replaceChildren();
        field('Business ID', node.key);
        field('Entity type', node.caption);
        const op = detailRequest = new AbortController();
        try {
            const data = await reader(op.signal)(model.state, 'attributes', {source: node.id});
            if (op.signal.aborted) return;
            for (const item of data.fields) field(item.label, item.value);
            if (data.truncated) field('Display limit', 'First 100 attributes shown');
        } catch (error) {
            if (!op.signal.aborted) host.append(row('Retry loading attributes', () => details(node)));
            report(error);
        }
    }

    function openPicker(type, saved) {
        closePicker();
        $('filters').hidden = true;
        picker = saved || {type, search: '', cursors: [''], next: ''};
        $('picker-title').textContent = 'Choose one ' + model.state.types.find(t => t.id === type).label;
        $('picker').hidden = false;
        $('value').value = picker.search;
        $('value').focus();
        candidates();
    }

    async function candidates() {
        pickerRequest?.abort();
        const op = pickerRequest = new AbortController();
        const {type, search, cursors} = picker;
        const host = $('results');
        host.textContent = 'Loading records…';
        $('page').textContent = 'Page ' + cursors.length;
        $('prev').disabled = $('next').disabled = true;
        try {
            const result = await reader(op.signal)(model.state, 'instances', {type, search, after: cursors.at(-1)});
            if (op.signal.aborted) return;
            picker.next = result.next;
            host.replaceChildren();
            for (const item of result.items) {
                host.append(row(item.label, () => focus(item), item.key !== item.label ? item.key : 'Choose'));
            }
            if (!result.items.length) host.textContent = 'No matching records.';
            host.scrollTop = 0;
            $('prev').disabled = cursors.length === 1;
            $('next').disabled = !picker.next;
        } catch (error) {
            if (!op.signal.aborted) host.replaceChildren(row('Retry loading records', candidates));
            report(error);
        }
    }

    function renderTypeKey(typeKey) {
        const host = $('checks'), legend = $('legend');
        const visible = new Set([...view.nodes.values()].map(n => n.type));
        host.replaceChildren();
        legend.replaceChildren();
        legend.hidden = !model.state.root || !view.nodes.size;
        for (const type of model.state.types) {
            if (visible.has(type.id)) {
                const entry = document.createElement('span');
                entry.setAttribute('role', 'listitem');
                entry.append(typeKey.symbol(type.id), type.label);
                legend.append(entry);
            }
            const label = document.createElement('label'), input = document.createElement('input');
            input.type = 'checkbox';
            input.className = 'form-check-input mt-0';
            input.checked = !model.state.hidden.has(type.id);
            input.onchange = () => {
                const checked = input.checked;
                input.checked = !checked;
                edit(d => checked ? d.state.hidden.delete(type.id) : d.state.hidden.add(type.id));
            };
            const count = document.createElement('small');
            count.textContent = type.count.toLocaleString();
            label.append(input, typeKey.symbol(type.id), type.label, count);
            host.append(label);
        }
    }

    function keyboard(e) {
        if (e.target !== $('graph')) return;
        const ids = [...view.nodes.keys()];
        if (!ids.length) return;
        if (e.key === 'Enter') activate(selected);
        else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            if (selected) menu(selected);
        } else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
            const delta = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1;
            select(ids[(ids.indexOf(selected) + delta + ids.length) % ids.length]);
        } else return;
        e.preventDefault();
    }

    function bind() {
        $('domain').onchange = e => {
            const value = e.target.value;
            e.target.value = model.state.domain;
            enter(value);
        };
        $('types').onclick = () => enter(model.state.domain);
        $('inferred').onchange = e => {
            const value = e.target.checked;
            e.target.checked = model.state.inferred;
            enter(model.state.domain, value);
        };
        $('back').onclick = () => move(-1);
        $('forward').onclick = () => move(1);
        $('open').onclick = () => activate(selected);
        $('more').onclick = () => menu(selected);
        $('collapse').onclick = () => edit(d => d.collapse(view.nodes.get(selected)));
        $('pin').onclick = () => edit(d => d.togglePin(view.nodes.get(selected)));
        $('details').onclick = () => details(view.nodes.get(selected));
        $('close-detail').onclick = () => { closeDetail(); $('graph').focus({preventScroll: true}); };
        $('close-picker').onclick = () => { cancel(); closePicker(); $('graph').focus(); };
        $('prev').onclick = () => { picker.cursors.pop(); candidates(); };
        $('next').onclick = () => { picker.cursors.push(picker.next); candidates(); };
        $('value').oninput = () => {
            cancel();
            pickerRequest?.abort();
            clearTimeout(searchTimer);
            picker.search = $('value').value;
            picker.cursors = [''];
            $('results').textContent = 'Searching…';
            $('prev').disabled = $('next').disabled = true;
            searchTimer = setTimeout(candidates, 230);
        };
        $('search').oninput = () => canvas.highlight(selected, $('search').value);
        $('search').onkeydown = e => {
            if (e.key !== 'Enter') return;
            const hit = [...view.nodes.values()].find(n => canvas.graph.getNodeAttribute(n.id, 'search').includes(canvas.query));
            if (!hit) return showNotification('No visible matches.', 'info');
            select(hit.id);
            if (!model.state.root) activate(hit.id);
        };
        $('filter').onclick = () => {
            closeDetail();
            closePicker();
            $('filters').hidden = !$('filters').hidden;
        };
        $('close-filter').onclick = () => { $('filters').hidden = true; $('filter').focus(); };
        $('show').onclick = () => edit(d => d.state.hidden.clear());
        $('hide').onclick = () => edit(d => { d.state.hidden = new Set(d.state.types.map(t => t.id)); });
        $('zoom-in').onclick = () => canvas.renderer.getCamera().animatedZoom();
        $('zoom-out').onclick = () => canvas.renderer.getCamera().animatedUnzoom();
        $('fit').onclick = () => canvas.fit();
        $('auto').onchange = () => {
            canvas.auto = $('auto').checked;
            if (canvas.auto) canvas.reflow();
            else canvas.simulation.stop();
        };
        $('reflow').onclick = () => canvas.reflow();
        $('reset').onclick = () => {
            if (model.state.root) edit(d => { d.reset(); d.state.hidden.clear(); }, {fresh: true, details: true});
            else enter(model.state.domain);
        };
        $('graph').onkeydown = keyboard;
        $('menu').onkeydown = e => {
            const items = [...$('menu').querySelectorAll('button:enabled')];
            const index = items.indexOf(document.activeElement);
            if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
                e.preventDefault();
                const step = e.key === 'ArrowUp' ? -1 : 1;
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length;
                items[next]?.focus();
            }
        };
        $('section').addEventListener('keydown', e => {
            if (e.key === 'Escape') { select(null); $('graph').focus(); }
        });
        $('section').addEventListener('pointerdown', e => {
            if (!$('menu').contains(e.target)) closeMenu();
        });
    }

    async function init() {
        if (loading) return;
        if (model) {
            canvas.renderer.refresh();
            return;
        }
        loading = true;
        $('loading').hidden = false;
        $('empty').hidden = true;
        try {
            const [ok, overview] = await Promise.all([SigmaGraph.loadLibraries(), request('/domains')]);
            if (!ok || !window.d3) throw new Error('Graph libraries could not load.');
            for (const d of overview.domains) $('domain').add(new Option(d.label, d.id));
            canvas = new BrowseCanvas($('graph'), {
                select, menu, expand, activate, pinned: id => model.state.pins.has(id)
            });
            model = new BrowseModel(overview);
            bind();
            history.push(capture());
            draw();
        } catch (error) {
            $('empty').hidden = false;
            $('empty').replaceChildren(row('Retry loading business domains', init));
            report(error);
        } finally {
            loading = false;
            $('loading').hidden = true;
        }
    }
    return {init};
})();
