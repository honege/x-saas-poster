const now = new Date();
const target = new Date('2026-11-07T04:55:00.000Z'); // 13:55:00 JST
const diffSec = Math.floor((target.getTime() - now.getTime()) / 1000);

console.log('Now UTC:   ', now.toISOString());
console.log('Now JST:   ', new Date(now.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', ' JST'));
console.log('Target UTC:', target.toISOString());
console.log('Target JST: 2026-11-07 13:55:00 JST');
console.log('Diff seconds:', diffSec);
