import { describe, expect, it } from 'vitest';

import { categorize } from '@cashight/domain/categorize';

describe('categorize — VIB markers', () => {
  it('classifies a VIB installment row', () => {
    expect(categorize('GD GOC TRA GOP KY HAN 3/12 TAI CELLPHONES')).toBe(
      'Installments',
    );
  });

  it('classifies a VIB service fee', () => {
    expect(categorize('Phi dich vu SMS The THANG 072026')).toBe('Fees & Interest');
  });

  it('classifies a VIB card repayment', () => {
    expect(categorize('Thanh toan sao ke the')).toBe('Payment');
  });

  it('still classifies the TPBank equivalents', () => {
    expect(categorize('Giao dich tra gop SHOPEE')).toBe('Installments');
    expect(categorize('Phi xu ly GD quoc te')).toBe('Fees & Interest');
    expect(categorize('TT QUA TPBANK EBANK')).toBe('Payment');
  });
});

describe('categorize — merchants', () => {
  it.each([
    ['OPENAI *CHATGPT SUBSCR', 'Software & Subscriptions'],
    ['DNH*GODADDY#0000000000', 'Software & Subscriptions'],
    ['PADDLE.NET* BJANGO', 'Software & Subscriptions'],
    ['Mua Hàng / CELLPHONES', 'Shopping'],
    ['ADIDAS VIETNAM', 'Shopping'],
    ['DECATHLONTP', 'Shopping'],
    ['CTCP THOI TRANG ABC', 'Shopping'],
    ['9PAY*TikTok Shop Selle', 'E-commerce'],
    ['PAYOO PIZZA4PS 01', 'Food & Dining'],
    ['PAYOO POPEYES00001', 'Food & Dining'],
    ['PAYOO TXCHICKEN', 'Food & Dining'],
    ['PAYOO_GYUKAKU', 'Food & Dining'],
    ['GIVRAL-01', 'Food & Dining'],
    ['CTY CP DMARIS ABC', 'Food & Dining'],
    ['OP *GALAXY CINEMA', 'Entertainment'],
    ['FS *SUPERCELLSTORE', 'Entertainment'],
    ['EPC*EPIC GAMES STORE', 'Entertainment'],
    ['12GO', 'Travel'],
    ['SHOP 12GOLD', 'Other'],
    ['CONG TY TNHH ABC', 'Other'],
  ])('files "%s" under %s', (description, category) => {
    expect(categorize(description)).toBe(category);
  });

  it('keeps an installment at a known shop as an installment', () => {
    expect(categorize('Giao dich tra gop CELLPHONES')).toBe('Installments');
    expect(categorize('CHUYEN TRA GOP KY HAN 12 THANG TAI CELLPHONES')).toBe('Installments');
  });

  it('recognises a VIB balance payment written with diacritics', () => {
    expect(categorize('Thanh Toán Dư Nợ')).toBe('Payment');
  });
});
