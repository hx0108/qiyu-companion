import {readFile, readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {test} from 'node:test'

const root = new URL('./', import.meta.url)
const gallery = JSON.parse(await readFile(new URL('gallery.json', root), 'utf8'))
const index = await readFile(new URL('README.md', root), 'utf8')
const project = await readFile(new URL('../../README.md', root), 'utf8')
const files = new Set(gallery.images.map(image => image.file))

test('The domestic, Arabic and English galleries contain nine distinct captures each', async () => {
  assert.equal(gallery.synthetic, true)
  assert.equal(files.size, 27)
  assert.equal(gallery.images.length, files.size)
  assert.equal(new Set(gallery.images.map(image => image.sha256)).size, files.size)
  for (const group of ['cn','sa-ar','sa-en']) {
    const actual = (await readdir(new URL(group + '/', root))).filter(name => name.endsWith('.png'))
    assert.equal(actual.length, 9)
    for (const name of actual) assert.ok(files.has(group + '/' + name), name)
  }
  for (const [,file] of project.matchAll(/<img src="docs\/screenshots\/([^"]+)"/g)) {
    assert.ok(files.has(file), file + ' must be included in the gallery')
  }
})

for (const {file, bytes, sha256} of gallery.images) {
  test(file + ' is linked and matches the original 2x PNG', async () => {
    assert.match(file, /^(cn|sa-ar|sa-en)\/[a-z-]+\.png$/)
    assert.ok(index.includes('src="' + file + '"'))
    assert.ok(index.includes('href="' + file + '"'))
    const png = await readFile(new URL(file, root))
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(png.readUInt32BE(16), 804)
    assert.equal(png.readUInt32BE(20), 1748)
    assert.equal(png.length, bytes)
    assert.equal(createHash('sha256').update(png).digest('hex'), sha256)
  })
}
