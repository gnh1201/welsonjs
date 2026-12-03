{ WelsonJS pas2js proof-of-concept sample
  SPDX-License-Identifier: GPL-3.0-or-later
  SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
  https://github.com/gnh1201/welsonjs

  Records, a class with a property, a loop, TStringList, string functions and
  an exception. The output is in poc.expected.txt. }

program poc;

{$mode objfpc}{$H+}

uses
  SysUtils, Classes;

type
  TPoint2D = record
    X, Y: Integer;
  end;

  TCounter = class
  private
    FCount: Integer;
  public
    procedure Add(AValue: Integer);
    property Count: Integer read FCount;
  end;

procedure TCounter.Add(AValue: Integer);
begin
  Inc(FCount, AValue);
end;

function Sum(N: Integer): Integer;
var
  i: Integer;
begin
  Result := 0;
  for i := 1 to N do
    Result := Result + i;
end;

var
  P: TPoint2D;
  C: TCounter;
  L: TStringList;
  S: string;
  i: Integer;
begin
  WriteLn('sum=', Sum(10));
  P.X := 3;
  P.Y := 4;
  WriteLn('point=', P.X, ',', P.Y);
  C := TCounter.Create;
  try
    for i := 1 to 5 do
      C.Add(i);
    WriteLn('count=', C.Count);
  finally
    C.Free;
  end;
  L := TStringList.Create;
  try
    L.Add('b');
    L.Add('a');
    L.Sort;
    WriteLn('list=', L.CommaText);
  finally
    L.Free;
  end;
  S := UpperCase('welson') + IntToStr(42);
  WriteLn(S);
  try
    raise Exception.Create('boom');
  except
    on E: Exception do
      WriteLn('caught=', E.Message);
  end;
end.
