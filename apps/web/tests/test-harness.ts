import Module from 'module'
import path from 'path'

const compiledRoot = path.resolve(__dirname, '..') // .tmp/test-dist/apps/web when compiled
const testsDir = __dirname

type ResolveFn = (
  request: string,
  parent: NodeModule | null | undefined,
  isMain: boolean,
  options?: unknown,
) => string

const origResolve = (Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename

;(Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename = function (
  request: string,
  parent: NodeModule | null | undefined,
  isMain: boolean,
  options?: unknown,
) {
  if (request === '@/backend/db') {
    return origResolve.call(this, path.join(testsDir, 'fake-db'), parent, isMain, options)
  }
  if (request === 'next/headers') {
    return origResolve.call(this, path.join(testsDir, 'mock-next-headers'), parent, isMain, options)
  }
  if (request === 'next-auth') {
    return origResolve.call(this, path.join(testsDir, 'mock-next-auth'), parent, isMain, options)
  }
  if (request.startsWith('@/')) {
    const rel = request.slice(2)
    const target = path.join(compiledRoot, 'src', rel)
    return origResolve.call(this, target, parent, isMain, options)
  }
  return origResolve.call(this, request, parent, isMain, options)
}

export {}
