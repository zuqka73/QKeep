import { transactionId } from '@qubic-labs/core'
import { addressToPublicKey32 } from '../crypto/qubic-keys'

export { addressToPublicKey32 }

export async function transactionIdFromBytes(signedTxBytes: Uint8Array): Promise<string> {
  return transactionId(signedTxBytes)
}
