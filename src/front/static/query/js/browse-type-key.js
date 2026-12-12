/* Allocate styles from the whole domain so filtering, expansion and history
 * never reassign a visible type. Symbols also work without colour. */
class BrowseTypeKey {
    static palette = [
        '#b63353', '#2468b2', '#7255ab', '#357549', '#ac511d', '#136678',
        '#9c456e', '#386343', '#795440', '#325ba7', '#6243a3', '#856109',
        '#087775', '#bb4c15', '#476c29', '#9d397e'
    ];

    static icons = new Map(Object.entries({
        study: 'journal-medical', studycountry: 'globe2', country: 'globe2', site: 'geo-alt-fill',
        subject: 'person-fill', patient: 'person-fill', candidate: 'person-badge',
        treatmentarm: 'capsule', treatmentcycle: 'arrow-repeat', adverseevent: 'exclamation-triangle-fill',
        tumorassessment: 'activity', efficacyoutcome: 'graph-up-arrow', dataquery: 'chat-left-text',
        committeeaction: 'clipboard-check', document: 'file-earmark-text', documentfield: 'input-cursor-text',
        evidence: 'search', citation: 'quote', person: 'person-fill', customer: 'person-circle',
        company: 'building', organization: 'buildings', product: 'box-seam', order: 'receipt',
        location: 'geo-alt-fill', account: 'wallet2', transaction: 'arrow-left-right'
    }));

    constructor(types) {
        this.styles = new Map();
        const sorted = [...types].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        for (const [i, type] of sorted.entries()) {
            const color = BrowseTypeKey.palette[i % BrowseTypeKey.palette.length];
            const icon = [type.name, type.label].map(s =>
                BrowseTypeKey.icons.get((s || '').toLowerCase().replace(/[\s_-]/g, ''))
            ).find(Boolean);
            const words = (type.label || type.name || '?').replace(/([a-z])([A-Z])/g, '$1 $2')
                .trim().split(/[\s_-]+/);
            const initials = words.length > 1 ? words.slice(0, 2).map(w => w[0]).join('') : words[0].slice(0, 2);
            this.styles.set(type.id, {color, icon, initials: initials.toUpperCase()});
        }
    }

    symbol(id, count) {
        const {color, icon, initials} = this.styles.get(id);
        const mark = document.createElement('span');
        mark.className = 'browse-symbol';
        mark.setAttribute('aria-hidden', 'true');
        mark.style.backgroundColor = color;
        if (count !== undefined) {
            mark.classList.add('is-group');
            const number = document.createElement('span');
            number.textContent = count.toLocaleString(undefined, {notation: 'compact'});
            number.style.fontSize = Math.min(.83, 2.25 / number.textContent.length) + 'em';
            mark.append(number);
        } else if (icon) {
            const glyph = document.createElement('i');
            glyph.className = 'bi bi-' + icon;
            mark.append(glyph);
        } else {
            const text = document.createElement('span');
            text.textContent = initials;
            mark.append(text);
        }
        return mark;
    }
}

if (typeof module !== 'undefined') module.exports = BrowseTypeKey;
