declare module 'tweetnacl' {
  export interface BoxKeyPair {
    publicKey: Uint8Array
    secretKey: Uint8Array
  }

  export const box: {
    (msg: Uint8Array, nonce: Uint8Array, theirPublicKey: Uint8Array, mySecretKey: Uint8Array): Uint8Array
    open(box: Uint8Array, nonce: Uint8Array, theirPublicKey: Uint8Array, mySecretKey: Uint8Array): Uint8Array | null
    keyPair(): BoxKeyPair
    keyPair: {
      (): BoxKeyPair
      fromSecretKey(secretKey: Uint8Array): BoxKeyPair
    }
    publicKeyLength: number
    secretKeyLength: number
    nonceLength: number
    overheadLength: number
  }
}
