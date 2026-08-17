// Centralized app configuration - avoid scattering magic numbers across components.

// A cadência de atualização do dashboard NÃO é um intervalo fixo: cada resposta
// de /api/portfolio informa em quantos segundos a cotação em cache expira no
// backend, e só a partir daí existe preço novo para buscar. O hook usePortfolio
// agenda a próxima leitura por esse valor; as constantes abaixo são apenas as
// guardas em torno dele.

// Margem somada à expiração informada pelo backend, para que a requisição
// chegue depois de o cache ter vencido - e não no mesmo instante, o que
// devolveria o valor antigo e desperdiçaria a chamada.
export const PRICE_REFRESH_GRACE_MS = 1_000;

// Piso de segurança: impede que uma expiração próxima de zero transforme o
// agendamento em um laço apertado de requisições.
export const PRICE_REFRESH_MIN_MS = 5_000;

// Usado quando a requisição falha ou a resposta não traz a expiração (backend
// mais antigo): sem isso, um erro pararia a atualização automática de vez.
export const PRICE_REFRESH_FALLBACK_MS = 30_000;

// Debounce delay for the crypto search input, in milliseconds.
export const SEARCH_DEBOUNCE_MS = 400;

export const CURRENCY = "BRL";
export const LOCALE = "pt-BR";
