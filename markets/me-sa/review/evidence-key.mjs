import {createHash} from 'node:crypto'

// Shared by offline evidence tooling. The release preflight does not need the test corpus.
export const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const code=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(x)
