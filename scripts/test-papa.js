const Papa = require('papaparse');

console.log('Test 1 simple quote:', Papa.parse('"hello world"').data);
console.log('Test 2 double quote:', Papa.parse('"""hello world"""').data);
console.log('Test 3 with escaped quote:', Papa.parse('"hello ""nested"" world"').data);
console.log('Test 4 no quote:', Papa.parse('hello world').data);
console.log('Test 5 Japanese with quotes:', Papa.parse('"陰キャなりに😌静かに"').data);
console.log('Test 6 raw extra quotes:', Papa.parse('""陰キャなりに😌静かに""').data);
