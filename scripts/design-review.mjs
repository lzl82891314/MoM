import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { changeReview } from '../mom/scripts/change-review.mjs'

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ref: { type: 'string' }, head: { type: 'string' },
    staged: { type: 'boolean' }, check: { type: 'boolean' },
  } })
  const root = fileURLToPath(new URL('../', import.meta.url))
  const result = changeReview(root, { ...values, goal: positionals.join(' ') })
  if (values.check && !result.paths.length) result.errors.push('当前范围没有差异。请用 --ref 指定改动前的提交。')
  if (values.check && (result.missing.length || result.errors.length)) process.exitCode = 1
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
