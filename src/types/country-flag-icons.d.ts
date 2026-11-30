// country-flag-icons ships its per-country SVG-string modules
// (`country-flag-icons/string/3x2/FI` and the rest) with no declarations, so
// each would otherwise compile as an untyped module. Each one's default export
// is the flag's SVG markup.
declare module "country-flag-icons/string/3x2/*" {
  const svg: string;
  export default svg;
}
