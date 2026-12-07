function normalize(value) {
    return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[-_]+/g, ' ').trim();
}

function score(text, query) {
    if (text === query)
        return 0;
    if (text.startsWith(query))
        return 1;
    if (text.includes(query))
        return 2;

    let penalty = 3;
    for (const word of query.split(/\s+/)) {
        let cursor = 0;
        for (const char of word) {
            const index = text.indexOf(char, cursor);
            if (index < 0)
                return Infinity;
            penalty += index - cursor + 1;
            cursor = index + 1;
        }
    }
    return penalty;
}

export function findCommands(commands, input) {
    const query = normalize(input);
    return commands
        .map(command => ({
            command,
            rank: query ? Math.min(score(normalize(command.label), query), score(normalize(command.id), query)) : 0,
        }))
        .filter(({ rank }) => Number.isFinite(rank))
        .sort((a, b) => a.rank - b.rank || a.command.label.localeCompare(b.command.label) ||
            a.command.id.localeCompare(b.command.id))
        .map(({ command }) => command);
}
