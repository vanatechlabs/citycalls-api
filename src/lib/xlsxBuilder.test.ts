import ExcelJS from 'exceljs';
import { buildXlsx, indiaExcelDate } from './xlsxBuilder';

const load = async (file: Buffer) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file as never);
  return workbook.worksheets[0];
};

describe('buildXlsx', () => {
  it('writes a title, info line, styled header and typed cells', async () => {
    const sheet = await load(await buildXlsx(
      ['Name', { header: 'Status', colors: { Active: ['DCFCE7', '15803D'] } }, 'Calls', 'Added On'],
      [['Vansh', 'Active', 4, indiaExcelDate('2026-10-07T08:00:00Z')], ['Riya', 'Closed', 0, null]],
      { title: 'Customers', subtitle: 'City: Noida' }
    ));
    expect(sheet.getCell('A1').value).toBe('CityCalls  |  Customers');
    expect(String(sheet.getCell('A2').value)).toMatch(/^2 records {3}• {3}City: Noida {3}• {3}Exported /);
    expect(sheet.getCell('A3').value).toBe('Name');
    expect(sheet.getCell('A3').font).toMatchObject({ bold: true, color: { argb: 'FFFFFFFF' } });
    expect(sheet.getCell('A3').fill).toMatchObject({ fgColor: { argb: 'FF3E8914' } });
    // Status pill colours, real numbers, and dates that read as India time.
    expect(sheet.getCell('B4').fill).toMatchObject({ fgColor: { argb: 'FFDCFCE7' } });
    expect(sheet.getCell('C4').value).toBe(4);
    expect((sheet.getCell('D4').value as Date).toISOString()).toBe('2026-10-07T13:30:00.000Z');
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 3 });
    expect(sheet.autoFilter).toBeTruthy();
  });

  it('keeps text that looks like a formula as text, and copes with no rows', async () => {
    const sheet = await load(await buildXlsx(['Name'], [['=1+1']], { title: 'Leads: [all]/2026' }));
    expect(sheet.getCell('A4').value).toBe('=1+1');
    expect(sheet.name).not.toMatch(/[\\/*?:[\]]/);
    expect((await load(await buildXlsx(['Name'], [], { title: 'Empty' }))).getCell('A3').value).toBe('Name');
  });
});
