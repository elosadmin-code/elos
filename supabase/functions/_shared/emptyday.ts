// Mensagem do resumo das 7h30 em dia sem nada no Elos. Funciona como convite de uso (CTA), sem repetir a mesma frase todo dia.
// Regras: domingo nunca; sabado so para quem nao registrou ninguem na semana; dia util gira por faixa de inatividade.

export interface EmptyDayInput {
  dow: number          // 0 = domingo ... 6 = sabado (fuso de Brasilia)
  idleDays: number     // dias desde o ultimo registro do usuario (contato, historia ou agenda); 99 se nunca
  dayIndex: number     // numero do dia (para girar as frases)
  newContacts7d: number // contatos cadastrados nos ultimos 7 dias
}

export interface EmptyDayResult { text: string; variant: string }

const A = [
  'Saiu de uma reunião agora? Um áudio de 20 segundos já registra tudo.',
  'Tem cartão de visita na carteira? Tira uma foto que eu cadastro.',
  'Tem alguém que você prometeu procurar e ainda não marcou? Me diga o nome e o prazo que eu lembro.',
  'Quem você conheceu esta semana e ainda não registrou? Me manda um áudio com o nome e o que combinaram, que eu cuido do resto.',
]
const B = [
  'Relação que esfria é venda que escapa. Com quem vale retomar esta semana?',
  'Cliente antigo também conta. Me diga quem você quer reencontrar e eu marco.',
  'Quer me contar a história com algum cliente? Diga: "quero te dar o contexto da minha relação com a Luiza Trajado".',
]

export function emptyDayMessage(i: EmptyDayInput): EmptyDayResult | null {
  if (i.dow === 0) return null
  const head = 'Bom dia! Elos aqui.\n\n'
  if (i.dow === 6) {
    if (i.newContacts7d > 0) return null
    return { variant: 'sab', text: `${head}Sábado é um bom dia para organizar a semana que vem. Quem merece um retorno na segunda? Me diga os nomes e eu já deixo marcado.` }
  }
  const idle = i.idleDays
  if (idle <= 2) { const k = i.dayIndex % A.length; return { variant: `a${k}`, text: `${head}Hoje não há nada no Elos.\n\n${A[k]}` } }
  if (idle <= 6) { const k = i.dayIndex % B.length; return { variant: `b${k}`, text: `${head}Hoje não há nada no Elos.\n\n${B[k]}` } }
  if (idle <= 13) {
    return { variant: 'c', text: `${head}Faz ${idle} dias que você não me conta ninguém. Quem merece um retorno esta semana? Um áudio de 20 segundos resolve.` }
  }
  // 14 dias ou mais: so segunda e quinta; 30 dias ou mais: so segunda
  if (idle >= 30 ? i.dow !== 1 : (i.dow !== 1 && i.dow !== 4)) return null
  return { variant: 'd', text: `${head}Faz um tempo que a gente não se fala. Se alguma relação importante esfriou, me diga o nome e eu ajudo a retomar.` }
}
