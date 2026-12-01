export interface CreatePixInput {
  txid: string;
  amountCents: number;
  description?: string;
  expiresIn: number; // segundos
  payer?: { name?: string; taxId?: string; email?: string };
  /** chave Pix recebedora (padrão: PIX_KEY) */
  pixKey?: string;
  /** nome do recebedor no BR Code (campo 59). Só vai junto quando a chave é do próprio lojista (padrão: PIX_MERCHANT_NAME) */
  merchantName?: string;
}

export interface PixProvider {
  name: string;
  /** tamanho do txid exigido pelo provedor */
  txidLength: number;
  /** txid devolvido substitui o gerado (ex.: Cora identifica a cobrança pelo id da fatura, inv_...) */
  createCharge(input: CreatePixInput): Promise<{ brCode: string; txid?: string }>;
  /** consulta o status real no PSP (null = provedor não confirma automaticamente) */
  getStatus(txid: string): Promise<{ paid: boolean; endToEndId?: string } | null>;
  /** cria uma chave Pix aleatória (EVP) no PSP, se suportado */
  createRandomKey?(): Promise<string>;
  /** devolução (reembolso) de um Pix recebido, se suportado pelo PSP */
  refund?(input: { endToEndId: string; refundId: string; amountCents: number; reason?: string; txid?: string }): Promise<{ providerId: string; status: 'COMPLETE' | 'PROCESSING' }>;
  /** reembolso pela cobrança (txid), sem precisar do endToEndId (Woovi) */
  refundByTxid?: boolean;
  /** cancela a cobrança no PSP, se suportado */
  cancel?(txid: string): Promise<void>;
  /** paga a cobrança no ambiente de testes do PSP (ex.: stage da Cora), se houver */
  simulatePayment?(txid: string): Promise<void>;
}

export interface BoletoAddress { zipCode: string; street: string; number?: string; neighborhood?: string; city: string; state: string; complement?: string }

/** address é opcional, mas o Inter exige o endereço do pagador para emitir boleto */
export interface BoletoCustomer { name: string; taxId: string; email?: string; cellphone?: string; address?: BoletoAddress | null }

export interface BoletoResult {
  providerChargeId: string;
  amount: number;
  dueDate: string;
  barcode: string;
  digitableLine: string;
  pdfUrl: string | null;
  brCode: string | null; // Pix do boleto híbrido (bolepix), quando o PSP oferece
}

export interface BoletoInput {
  customId: string;
  amountCents: number;
  dueDate: string; // YYYY-MM-DD
  description: string;
  customer: BoletoCustomer;
  finePercent?: number;      // multa após vencimento (%)
  interestMonthly?: number;  // juros ao mês (%)
}

export interface CarnetInput extends Omit<BoletoInput, 'amountCents' | 'dueDate'> {
  totalCents: number;
  installments: number;
  firstDueDate: string;
}

export interface BoletoProvider {
  name: string;
  createBoleto(i: BoletoInput): Promise<BoletoResult>;
  createCarnet(i: CarnetInput): Promise<{ carnetId: string; pdfUrl: string | null; parcels: BoletoResult[] }>;
  getStatus(providerChargeId: string): Promise<{ paid: boolean } | null>;
  cancel?(providerChargeId: string): Promise<void>;
  /** dados do boleto de novo (o Inter emite de forma assíncrona; a linha digitável pode chegar depois) */
  getBoleto?(providerChargeId: string): Promise<BoletoResult | null>;
  /** PDF do boleto pela API do PSP, quando ele não dá uma URL pública (Inter) */
  getPdf?(providerChargeId: string): Promise<Buffer>;
  /** paga o boleto no ambiente de testes do PSP (ex.: stage da Cora), se houver */
  simulatePayment?(providerChargeId: string): Promise<void>;
}
