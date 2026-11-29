// Read as text with { type: 'text' }, which a compiled release also embeds.
declare module '*.md' {
  const text: string
  export default text
}
