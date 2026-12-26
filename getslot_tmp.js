const {keccak_256}=require('@noble/hashes/sha3.js');
const v1='cdd37ada79f589c15bd4f8fd2083dc88e34a2af2';
// mapping(address=>uint256) at slot 0: keccak(pad32(addr) . pad32(slot))
const buf=Buffer.concat([Buffer.alloc(12,0), Buffer.from(v1,'hex'), Buffer.alloc(32,0)]);
console.log('0x'+Buffer.from(keccak_256(buf)).toString('hex'));