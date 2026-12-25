// Coordonatele sunt indicii locurilor inițiale. Nu mutăm jucătorii în listă
// înainte de terminarea tuturor departajărilor.
export function newDraw(count) {
  return { scores: Array.from({ length: count }, () => []), last: null };
}

/** Sortează doar locurile cu aceeași serie de aruncări. O serie nouă
 * nu poate schimba clasarea față de un jucător deja departajat. */
export function drawStatus({ scores }) {
  const groups = [scores.map((_, i) => i)];
  const serial = scores.reduce((sum, row) => sum + row.length, 0);
  let pending = null;
  for (let i = 0; i < groups.length; i++) {
    const seats = groups[i];
    if (seats.length < 2) continue;
    const depth = Math.min(...seats.map(seat => scores[seat].length));
    // Caută prima aruncare diferită în grup. Dacă nu există, urmează
    // jucătorul care încă nu a aruncat la nivelul curent.
    let round = 0;
    while (round < depth && seats.every(seat => scores[seat][round] === scores[seats[0]][round])) round++;
    if (round === depth) {
      pending ??= { seats, round, next: seats.find(seat => scores[seat].length === depth) };
      continue;
    }
    const byDie = Array.from({ length: 6 }, () => []);
    for (const seat of seats) byDie[6 - scores[seat][round]].push(seat);
    groups.splice(i, 1, ...byDie.filter(group => group.length));
    i--; // rezolvă mai întâi departajările pentru locurile din față
  }
  return { serial, order: groups.flat(), pending };
}

export function recordRoll(draw, seat, value) {
  if (!Number.isInteger(value) || value < 1 || value > 6) return null;
  if (drawStatus(draw).pending?.next !== seat) return null;
  return { last: seat, scores: draw.scores.map((row, i) => i === seat ? [...row, value] : row) };
}

export function decodeDraw(draw, playerCount) {
  if (draw == null) return null;
  if (!Array.isArray(draw.scores) || draw.scores.length !== playerCount ||
      !draw.scores.every(row => Array.isArray(row) && row.every(v => Number.isInteger(v) && v >= 1 && v <= 6)) ||
      (draw.last != null && (!Number.isInteger(draw.last) || !draw.scores[draw.last]?.length))) {
    throw new Error('Aruncări invalide la stabilirea ordinii.');
  }
  return { scores: draw.scores, last: draw.last ?? null };
}
