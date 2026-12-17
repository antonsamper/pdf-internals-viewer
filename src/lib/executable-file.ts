/**
 * Extensions that open as a program, a script, an installer, a shortcut or a page that runs scripts, as one string per group so a test of one
 * extension in each covers the list.
 */
const EXECUTABLE_EXTENSIONS = new Set(
  [
    // Outlook's blocked attachments, apart from certificates, Outlook data files and temporary files, which don't run code.
    `
      ade adp apk app appcontent-ms application appref-ms appx asp aspx asx bas bat bgi cab cdxml chm cmd cnt com cpl csh diagcab exe
      fxp gadget grp hlp hpj hta htc img inf ins iso isp its jar jnlp js jse ksh library-ms lnk mad maf mag mam maq mar mas mat mau mav
      maw mcf mda mdb mde mdt mdw mdz mht mhtml msc msh msh1 msh1xml msh2 msh2xml mshxml msi msp mst msu ops osd pcd pif pl plg prf prg
      printerexport ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psdm1 pssc py pyc pyo pyw pyz pyzw reg scf scr sct search-ms settingcontent-ms
      shb shs theme udl url vb vbe vbp vbs vhd vhdx vsmacros vsw webpnp website ws wsb wsc wsf wsh xbap xll xnk
    `,
    // Windows app packages.
    'appxbundle msix msixbundle',
    // macOS scripts, installers, disk images and location files.
    'action applescript command dmg fileloc inetloc mpkg pkg scpt scptd terminal tool webloc workflow',
    // Linux scripts, launchers and packages.
    'appimage bash deb desktop rpm run sh zsh',
    // Pages a browser opens and runs scripts in.
    'htm html shtml svg svgz xht xhtml',
  ]
    .join(' ')
    .trim()
    .split(/\s+/)
);

/**
 * The final extension of `filename`, lowercased, when opening the saved file can run code. Takes the cleaned name that is saved, which never
 * ends in a dot or space, so the extension it reports is the one the operating system sees.
 */
export const executableExtension = (filename: string): string | undefined => {
  const dot = filename.lastIndexOf('.');
  const extension = filename.slice(dot + 1).toLowerCase();

  return dot >= 0 && EXECUTABLE_EXTENSIONS.has(extension) ? extension : undefined;
};
