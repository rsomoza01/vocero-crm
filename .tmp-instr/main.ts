
import { searchProducts } from "./fb";
(async () => {
  for (const q of ["citrato potasio tab meq", "citrato potasio", "potasio meq"]) {
    const out = await searchProducts("27", q, 25);
    console.log(`>>> q=${JSON.stringify(q)} -> ${out.length}\n`);
  }
})();
