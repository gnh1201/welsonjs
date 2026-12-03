{ WelsonJS version resource and icon for pas2js.exe
  SPDX-License-Identifier: GPL-3.0-or-later
  SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
  https://github.com/gnh1201/welsonjs

  build-pas2js.sh and build-pas2js.ps1 load this unit before the uses clause of
  the unmodified upstream pas2js.pp (fpc -FaWelsonJSRes) when the target is
  Windows, so that welsonjs-pas2js.res is linked into pas2js.exe. The build
  script writes welsonjs-pas2js.rc from welsonjs-pas2js.rc.in and compiles it
  with windres into the build folder first. It has no code. }
unit WelsonJSRes;

{$mode objfpc}

interface

implementation

{$R welsonjs-pas2js.res}

end.
