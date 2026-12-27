import { createContext, useContext } from "react";

export const AgendaContext = createContext<{ show: (id?: string) => void; visible: boolean; selection: string } | null>(null);
export const useAgenda = () => useContext(AgendaContext);
