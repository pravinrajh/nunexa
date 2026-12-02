import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(process.cwd(), 'src/frontend')

describe('Phase 5 product UX source contracts', () => {
  it('templates panel uses stable clientId keys (ISS-14)', () => {
    const src = readFileSync(join(root, 'templates-panel.tsx'), 'utf8')
    assert.doesNotMatch(src, /key=\{`\$\{f\.name\}-\$\{idx\}`\}/)
    assert.match(src, /key=\{f\.clientId\}/)
    assert.match(src, /schemaPreviewSample/)
  })

  it('templates panel exposes editable T3 extraction rules on drafts', () => {
    const src = readFileSync(join(root, 'templates-panel.tsx'), 'utf8')
    assert.match(src, /function addRule/)
    assert.match(src, /function updateRule/)
    assert.match(src, /extraction_rules: active\.extraction_rules/)
    assert.match(src, /Extraction rules \(T3\)/)
  })

  it('developer docs include API playground and invite accept page exists', () => {
    const settings = readFileSync(join(root, 'settings-panel.tsx'), 'utf8')
    assert.match(settings, /ApiPlayground/)
    const playground = readFileSync(join(root, 'api-playground.tsx'), 'utf8')
    assert.match(playground, /\/api\/v1\/extractions/)
    const invite = readFileSync(join(process.cwd(), 'src/app/invite/page.tsx'), 'utf8')
    assert.match(invite, /\/api\/org\/invites\/accept/)
  })

  it('extract panel remounts on session and wires tool→template (ISS-15)', () => {
    const src = readFileSync(join(root, 'extract-panel.tsx'), 'utf8')
    assert.match(src, /sessionKey/)
    assert.match(src, /TOOL_DOC_TYPE/)
    assert.match(src, /\/api\/jobs\/\$\{.*\}\/cancel/)
    assert.match(src, /\/api\/jobs\/\$\{.*\}\/corrections/)
  })

  it('page shell has business tabs, dialog a11y, and hash routing', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/page.tsx'), 'utf8')
    assert.match(src, /role="dialog"/)
    assert.match(src, /aria-modal/)
    assert.match(src, /aria-current/)
    assert.match(src, /business\/\$\{/)
    assert.match(src, /DocumentMemoryPanel/)
    assert.match(src, /OnboardingTips/)
    assert.match(src, /onOpenReview/)
  })

  it('workspace overview is a composition not a tile dump', () => {
    const src = readFileSync(join(root, 'workspace-overview.tsx'), 'utf8')
    assert.match(src, /nx-ws-metrics/)
    assert.match(src, /onOpenReview/)
    assert.doesNotMatch(src, /nx-stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3/)
  })

  it('tailwind radii keep panels soft and pills via rounded-full only', () => {
    const src = readFileSync(join(process.cwd(), 'tailwind.config.ts'), 'utf8')
    assert.match(src, /xl:\s*"1rem"/)
    // ITAM-inspired UI: 2xl stays at 1rem; 3xl is the softest panel radius
    assert.match(src, /"2xl":\s*"1rem"/)
    assert.match(src, /"3xl":\s*"1\.25rem"/)
    assert.doesNotMatch(src, /xl:\s*"9999px"/)
    assert.doesNotMatch(src, /md:\s*"9999px"/)
  })

  it('filter toggles use SlidingChipRow motion', () => {
    for (const file of ['review-panel.tsx', 'document-memory-panel.tsx', 'document-comparator.tsx']) {
      const src = readFileSync(join(root, file), 'utf8')
      assert.match(src, /SlidingChipRow/)
      assert.match(src, /data-chip=/)
    }
  })

  it('settings panel renders credit lots and empty webhook default', () => {
    const src = readFileSync(join(root, 'settings-panel.tsx'), 'utf8')
    assert.match(src, /credit_lots/)
    assert.doesNotMatch(src, /webhook\.site\/your-uuid/)
    assert.match(src, /mode\?: SettingsMode/)
  })

  it('corrections API preserves original extraction snapshot', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/app/api/jobs/[id]/corrections/route.ts'),
      'utf8',
    )
    assert.match(src, /_original_extracted/)
    assert.match(src, /user_correction/)
    assert.match(src, /requireAuthorizedJob/)
    assert.doesNotMatch(src, /DocumentMemory/)
  })

  it('document memory API is read-only org scoped', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/document-memory/route.ts'), 'utf8')
    assert.match(src, /findMany/)
    assert.match(src, /organizationId: orgId/)
    assert.doesNotMatch(src, /db\.documentMemory\.(create|update|delete)/)
  })
})
