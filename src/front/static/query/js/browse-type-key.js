/* Use ontology metadata only. Resolve repeated icons and initials against the
 * full catalogue so filters, page loads and history keep the same symbols. */
class BrowseTypeKey {
    static graphemes = new Intl.Segmenter();

    static icon(value) {
        if (typeof value !== 'string') return '';
        const icon = value.trim();
        if (!icon || icon.length > 32) return '';
        const segments = BrowseTypeKey.graphemes.segment(icon);
        return [...segments].length === 1 ? icon : '';
    }

    static abbreviation(type, used) {
        const words = (type.label || type.name || type.id)
            .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toUpperCase()
            .match(/[\p{L}\p{N}]+/gu) || [];
        const letters = [...words.join('')];
        const first = letters[0] || '';
        const initials = words.slice(0, 2).map(word => [...word][0]).join('');
        const candidates = words.length > 1 ? [initials] : [];
        for (const letter of letters.slice(1)) candidates.push(first + letter);
        if (first) candidates.push(first);
        for (const candidate of candidates) {
            if (!used.has(candidate)) return candidate;
        }
        // Even identical labels and punctuation-only names need a unique key.
        for (let n = 1; ; n++) {
            const code = first + n.toString(36).toUpperCase();
            if (!used.has(code)) return code;
        }
    }

    constructor(types) {
        this.styles = new Map();
        const frequency = new Map();
        const sorted = [...types].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        for (const type of sorted) {
            const icon = BrowseTypeKey.icon(type.emoji);
            this.styles.set(type.id, {color: type.color, icon});
            if (icon) frequency.set(icon, (frequency.get(icon) || 0) + 1);
        }
        const used = new Set(frequency.keys());
        for (const type of sorted) {
            const style = this.styles.get(type.id);
            if (frequency.get(style.icon) === 1) continue;
            style.icon = '';
            style.initials = BrowseTypeKey.abbreviation(type, used);
            used.add(style.initials);
        }
    }

    symbol(id, count) {
        const {color, icon, initials} = this.styles.get(id);
        const mark = document.createElement('span');
        mark.className = 'browse-symbol';
        mark.setAttribute('aria-hidden', 'true');
        mark.style.backgroundColor = color;
        const text = document.createElement('span');
        if (count !== undefined) {
            mark.classList.add('is-group');
            text.textContent = count.toLocaleString(undefined, {notation: 'compact'});
            text.style.fontSize = Math.min(.83, 2.25 / text.textContent.length) + 'em';
        } else if (icon) {
            text.className = 'browse-type-icon';
            text.textContent = icon;
        } else {
            text.textContent = initials;
            if (initials.length > 2) text.style.fontSize = 1.8 / initials.length + 'em';
        }
        mark.append(text);
        return mark;
    }
}

if (typeof module !== 'undefined') module.exports = BrowseTypeKey;
