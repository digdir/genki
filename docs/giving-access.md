# Giving people access to genki

For organisations that use genki. Rights are given in Altinn, the same way as for other public services; genki only reads them ([ADR 0027](adr/0027-platform-rights.md), [ADR 0036](adr/0036-delegating-platform-rights.md)).

## Who has access from the start

- The general manager (DAGL) has all five rights as soon as Digdir has approved the organisation.
- Nobody else has any right until someone gives it. Board members, other roles and access packages give nothing.
- Digdir's own employees get their rights from groups in Entra ID instead.

## The five rights

The resource in Altinn is called «Generativ KI-plattform». Altinn names the rights as in the first column; genki shows the second.

| In Altinn               | In genki                       | What it lets the person do                                                     |
| ----------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| Bruke tjenester         | Bruke tjenester                | Use the services the organisation has put into use                             |
| Administrere tjenester  | Administrere tjenester         | Build, change, test and publish services, keys and integrations                |
| Administrere datasett   | Administrere dokumentsamlinger | Add sources, upload files and manage document collections                      |
| Registrere byggeklosser | Legge til i katalogen          | Add tools and connections to the catalogue, and set the organisation's secrets |
| Se forbruk og kostnad   | Se forbruk og kostnad          | See usage, cost and quota                                                      |

Most people need only «Bruke tjenester».

## Giving an employee a right

1. The general manager, the main administrator or an access manager logs in to Altinn and acts for the organisation.
2. In access management, they find the person and give the right on the resource «Generativ KI-plattform». Each right is given on its own.
3. The person gets the right in genki within about four minutes, at their next login or page load.

In genki, «Gi en kollega tilgang» on Tilgang writes this request for you, with Altinn's names, so you only send it to your access manager. A person without any right sees the same kind of message on Tilgang.

## Take care with «Legge til i katalogen»

A person with «Legge til i katalogen» (Registrere byggeklosser in Altinn) can register tools and connections that call out of genki with the organisation's secrets, and can set those secrets. Give it only to people you would trust with every secret the organisation keeps in genki. Which hosts a secret may be sent to still needs «Administrere tjenester».

## Who can see who has access

Anyone in the organisation with at least one of the five rights can see on Tilgang who holds which right and which services are limited to whom. A person with no right sees only what to ask for.
