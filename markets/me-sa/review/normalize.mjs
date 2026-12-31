export const normalize=lines=>lines.join(' ').normalize('NFKC').toLowerCase()
  .replace(/[\p{M}\p{P}\p{Z}\p{Cf}\sـ]/gu,'')
