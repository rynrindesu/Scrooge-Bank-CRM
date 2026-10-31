import test from 'node:test'
import assert from 'node:assert/strict'
import { isPreviewableImage } from '../src/document-preview.js'

test('JPEG and PNG documents are shown inline, whatever the case of the type', () => {
  assert.equal(isPreviewableImage('image/jpeg'), true)
  assert.equal(isPreviewableImage('image/png'), true)
  assert.equal(isPreviewableImage('IMAGE/PNG'), true)
})

test('PDFs and unknown types are not shown inline', () => {
  assert.equal(isPreviewableImage('application/pdf'), false)
  assert.equal(isPreviewableImage(''), false)
  assert.equal(isPreviewableImage(undefined), false)
})
