FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY backend/BedsideAssistance.Api.csproj backend/
RUN dotnet restore backend
COPY backend/ backend/

FROM build AS test-runner
COPY MRTS1053.slnx ./
COPY tests/ tests/
RUN dotnet restore tests
ENTRYPOINT ["dotnet", "test", "tests", "--no-restore"]

FROM build AS publish
RUN dotnet publish backend -c Release --no-restore -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
COPY --from=publish /out/ ./
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "BedsideAssistance.Api.dll"]
