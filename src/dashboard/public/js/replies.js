// What gets replies: the one sentence of the What gets replies card. It lives apart from the page so it holds no DOM.

/** Each side of the comparison needs this many applications before it says anything. */
const FLOOR = 10;
/** The rate of the high-scored jobs over the rate of the rest: from here up they "got a reply k times as often", from the other limit down "less often". */
const MUCH_MORE = 1.25;
const MUCH_LESS = 0.8;

/** A share from 0 to 1 as "8.2%" (one decimal, a trailing .0 kept: the card writes every rate the same way). */
export function rateText(fraction) {
  return `${(fraction * 100).toFixed(1)}%`;
}

/**
 * The sentence over the card's bars. It compares the jobs the AI scored 70 or more with the scored rest (the bands under 70) once each
 * side has at least ten applications, then adds the owner's threshold when there is one.
 */
export function repliesSentence(replies) {
  const bands = Array.isArray(replies?.byScore) ? replies.byScore : [];
  const sum = (list) => list.reduce((total, band) => ({ applications: total.applications + band.applications, replied: total.replied + band.replied }), { applications: 0, replied: 0 });
  const high = sum(bands.filter((band) => band.band === '85-100' || band.band === '70-84'));
  const rest = sum(bands.filter((band) => band.band !== '85-100' && band.band !== '70-84'));
  const threshold = typeof replies?.aiMinScore === 'number' ? ` Your threshold is ${replies.aiMinScore}.` : '';
  if (high.applications < FLOOR || rest.applications < FLOOR) return `Too few scored applications to compare yet.${threshold}`;
  const a = high.replied / high.applications;
  const b = rest.replied / rest.applications;
  if (b === 0) {
    if (a === 0) return `No scored application has had a reply yet.${threshold}`;
    return `Jobs the AI scored 70 or more got replies (${rateText(a)}); the rest got none yet.${threshold}`;
  }
  const ratio = a / b;
  if (ratio >= MUCH_MORE) return `Jobs the AI scored 70 or more got a reply ${Number(ratio.toFixed(1))} times as often as the rest.${threshold}`;
  if (ratio <= MUCH_LESS) return `Jobs the AI scored 70 or more got replies less often than the rest (${rateText(a)} against ${rateText(b)}).${threshold}`;
  return `Jobs the AI scored 70 or more got replies about as often as the rest (${rateText(a)} and ${rateText(b)}).${threshold}`;
}
