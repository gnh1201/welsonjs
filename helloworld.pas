{ helloworld.pas
  Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
  SPDX-License-Identifier: GPL-3.0-or-later
  https://github.com/gnh1201/welsonjs

  Pascal example: cscript app.js helloworld.pas
  app.js compiles it to JavaScript with pas2js (see native/pas2js/README.md)
  and runs the program when it calls main(), like the other helloworld files. }

program helloworld;

{$mode objfpc}{$H+}

uses
  SysUtils, Classes;

type
  TGreeter = class
  private
    FName: string;
  public
    constructor Create(const AName: string);
    function Greet: string;
  end;

constructor TGreeter.Create(const AName: string);
begin
  inherited Create;
  FName := AName;
end;

function TGreeter.Greet: string;
begin
  Result := 'Hello ' + FName;
end;

function Add(X, Y, Z: Integer): Integer;
begin
  Result := X + Y + Z;
end;

var
  Greeter: TGreeter;
  List: TStringList;
  I: Integer;
begin
  Greeter := TGreeter.Create('world, Pascal');
  try
    WriteLn(Greeter.Greet);
  finally
    Greeter.Free;
  end;

  WriteLn(Add(1, 2, 3)); // 6

  List := TStringList.Create;
  try
    for I := 1 to 3 do
      List.Add('item ' + IntToStr(I));
    WriteLn(List.CommaText);
  finally
    List.Free;
  end;
end.
