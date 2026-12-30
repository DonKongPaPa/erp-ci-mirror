import { createContext } from 'react';

/** Phone cards render their row menu inside this context so the ⋮ trigger is a 40px target (R-101 §6). */
export const RowActionCardContext = createContext(false);
