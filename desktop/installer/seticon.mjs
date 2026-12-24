import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import fs from 'fs';
const exePath = process.argv[2], icoPath = process.argv[3];
const exe = PELibrary.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(exe);
const before = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries).map(g => g.id);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const gid = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, lang, ico.icons.map(i => i.data));
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
if (vi) {
  const l = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setStringValues(l, { FileDescription: 'My Vault', ProductName: 'My Vault', CompanyName: '', LegalCopyright: '', OriginalFilename: 'My Vault.exe', InternalName: 'My Vault' });
  vi.setFileVersion(1, 4, 0, 0); vi.setProductVersion(1, 4, 0, 0);
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('icon groups before:', before, '-> replaced group', gid);
